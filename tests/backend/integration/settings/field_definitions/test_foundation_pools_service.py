"""MASTER-01 资金账户主数据 Service：建池、停用、删除与审计。"""
from __future__ import annotations

import pytest
from sqlalchemy import select

from app.core.errors import AppError, ErrorCode
from app.domain.enums import AuditAction, PoolStatus
from app.domain.foundation import AuditLog, Pool
from app.settings.field_definitions.order_types import list_order_types
from app.settings.field_definitions.pools import (
    assert_pool_usable,
    create_pool,
    delete_pool,
    set_pool_status,
    update_pool,
)
from app.settings.field_definitions.seeds import seed_foundation


class TestSeed:
    def test_seed_is_idempotent(self, db):
        first = seed_foundation(db, actor="pytest", include_example_data=True)
        db.commit()
        second = seed_foundation(db, actor="pytest", include_example_data=True)
        db.commit()

        assert first["pools_created"] == 2
        assert first["order_types_created"] == 3
        assert first["default_pool_marked"] == 1
        assert second["pools_created"] == 0
        assert second["pools_skipped"] == 2
        assert second["order_types_created"] == 0
        assert second["order_types_skipped"] == 3

    def test_seeded_pools_and_order_types(self, seeded_db):
        invest = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
        profit = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
        assert invest is not None and profit is not None
        assert invest.pool_type == "INVEST"
        assert profit.pool_type == "PROFIT"

        codes = {item.code: item for item in list_order_types(seeded_db)}
        for code in ("HS", "TH", "DG"):
            assert codes[code].is_active is True

    def test_seed_writes_audit(self, seeded_db):
        count = (
            seeded_db.query(AuditLog)
            .filter(AuditLog.entity_type == "Seed", AuditLog.entity_id == "M0")
            .count()
        )
        assert count >= 1


class TestPools:
    def test_create_pool_allocates_code(self, db):
        pool = create_pool(db, name="代客保管池", actor="pytest")
        db.commit()
        assert pool.code == "pool_01"
        assert pool.status == PoolStatus.ACTIVE.value

    def test_pool_code_is_immutable(self, db):
        pool = create_pool(db, name="临时池", actor="pytest")
        db.commit()
        updated = update_pool(db, pool.id, expected={key: getattr(pool, key) for key in ("name", "pool_type", "note", "is_default")}, actor="pytest", name="临时池改名")
        assert updated.code == "pool_01"
        assert updated.name == "临时池改名"

    def test_delete_blocked_when_pool_has_cashflow(self, db):
        from datetime import date
        from app.domain.trade_models.cashflow import Cashflow

        pool = create_pool(db, name="带流水池", actor="pytest")
        db.add(Cashflow(flow_no="SR-POOL-TEST", pool_id=pool.id, occurred_on=date(2026, 10, 17),
                        direction="IN", amount="1", created_by="pytest", updated_by="pytest"))
        db.commit()
        with pytest.raises(AppError) as exc:
            delete_pool(db, pool.id, actor="pytest")
        assert exc.value.code == ErrorCode.POOL_HAS_TRANSACTIONS
        assert db.scalar(select(Pool).where(Pool.code == pool.code)) is not None

    def test_delete_blocked_by_reconciliation_without_cashflow(self, seeded_db):
        from datetime import date
        from app.domain.trade_models.cashflow import BalanceSnapshot, Reconciliation
        from app.finance.reconciliation.create import create_reconciliation

        pool = create_pool(seeded_db, name="已对账空账户", actor="pytest")
        create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=date(2026, 11, 1), statement_balance="0", actor="pytest")
        seeded_db.commit()
        with pytest.raises(AppError, match="关联业务记录"):
            delete_pool(seeded_db, pool.id, actor="pytest")
        assert seeded_db.get(Pool, pool.id) is not None
        assert seeded_db.scalar(select(Reconciliation.id).where(Reconciliation.pool_id == pool.id)) is not None
        assert seeded_db.scalar(select(BalanceSnapshot.id).where(BalanceSnapshot.pool_id == pool.id)) is not None

    def test_delete_allowed_when_empty(self, db):
        pool = create_pool(db, name="空池", actor="pytest")
        db.commit()
        delete_pool(db, pool.id, actor="pytest")
        db.commit()
        assert db.scalar(select(Pool).where(Pool.code == "pool_01")) is None

    def test_disable_pool_blocks_new_usage(self, db):
        pool = create_pool(db, name="将停用", actor="pytest")
        db.commit()
        set_pool_status(db, pool.id, PoolStatus.DISABLED.value, actor="pytest")
        db.commit()
        with pytest.raises(AppError) as exc:
            assert_pool_usable(db, pool.id)
        assert exc.value.code == ErrorCode.POOL_DISABLED

    def test_pool_update_writes_audit(self, db):
        pool = create_pool(db, name="审计池", actor="pytest")
        db.commit()
        update_pool(db, pool.id, expected={key: getattr(pool, key) for key in ("name", "pool_type", "note", "is_default")}, actor="pytest", note="改备注")
        db.commit()
        rows = (
            db.query(AuditLog)
            .filter(AuditLog.entity_type == "Pool", AuditLog.entity_id == str(pool.id))
            .all()
        )
        actions = {row.action for row in rows}
        assert AuditAction.POOL_CREATE.value in actions
        assert AuditAction.POOL_UPDATE.value in actions

    def test_assert_pool_usable_returns_active_pool(self, db):
        """覆盖 assert_pool_usable 的成功返回路径（pools.py:189）。"""
        pool = create_pool(db, name="可用池", actor="pytest")
        db.commit()
        result = assert_pool_usable(db, pool.id)
        assert result.id == pool.id
        assert result.status == PoolStatus.ACTIVE.value

    @pytest.mark.parametrize("pool_id", [True, False, 0, -1, "1", 2147483648])
    def test_assert_pool_usable_rejects_invalid_id_without_breaking_transaction(self, db, pool_id):
        from app.core.errors import Validation

        with pytest.raises(Validation, match="pool_id"):
            assert_pool_usable(db, pool_id)
        assert db.scalar(select(1)) == 1

    @pytest.mark.parametrize("operation", ["update", "status", "delete"])
    @pytest.mark.parametrize("pool_id", [True, 0, 2147483648])
    def test_pool_management_rejects_invalid_id_before_lock(self, db, operation, pool_id):
        from app.core.errors import Validation

        with pytest.raises(Validation, match="pool_id"):
            if operation == "update":
                update_pool(db, pool_id, expected={}, name="无效", actor="pytest")
            elif operation == "status":
                set_pool_status(db, pool_id, PoolStatus.DISABLED.value, actor="pytest")
            else:
                delete_pool(db, pool_id, actor="pytest")
        assert db.scalar(select(1)) == 1


class TestDefaultPoolAndLookup:
    """Task #5 补口：默认资金账户语义（2026-11-17 路由下线后）与代码查找分支。"""

    def test_missing_default_reports_one_consistent_active_pool_snapshot(self, db):
        from sqlalchemy import event
        from app.settings.field_definitions.pools import require_default_pool

        pools = [create_pool(db, name=name, actor="pytest") for name in ("甲池", "乙池")]
        db.flush()
        reads = []

        def count_pool_reads(conn, cursor, statement, parameters, context, executemany):
            if statement.lstrip().upper().startswith("SELECT") and "FROM pools" in statement:
                reads.append(statement)

        connection = db.connection()
        event.listen(connection, "before_cursor_execute", count_pool_reads)
        try:
            with pytest.raises(AppError) as exc:
                require_default_pool(db)
        finally:
            event.remove(connection, "before_cursor_execute", count_pool_reads)
        assert exc.value.code == ErrorCode.POOL_ROUTE_MISSING
        assert set(exc.value.details["active_pool_ids"]) == {pool.id for pool in pools}
        assert exc.value.details["default_pool_ids"] == []
        assert len(reads) == 1

    def test_require_default_pool_raises_when_no_default(self, db):
        """两个活动池且无 is_default：无法确定唯一默认账户，须拒绝落账。"""
        from app.settings.field_definitions.pools import require_default_pool

        create_pool(db, name="甲池", actor="pytest")
        create_pool(db, name="乙池", actor="pytest")
        db.commit()
        with pytest.raises(AppError) as exc:
            require_default_pool(db)
        assert exc.value.code == ErrorCode.POOL_ROUTE_MISSING
        assert exc.value.details["active_pool_ids"]

    def test_switch_default_moves_exclusive_flag(self, seeded_db):
        """切换默认账户：旧默认被清、新默认唯一；再显式取消后无默认。"""
        invest = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
        profit = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
        assert invest.is_default is True
        assert profit.is_default is False

        update_pool(seeded_db, profit.id, expected={key: getattr(profit, key) for key in ("name", "pool_type", "note", "is_default")}, actor="pytest", is_default=True)
        assert profit.is_default is True
        assert seeded_db.scalar(select(Pool).where(Pool.code == "pool_01")).is_default is False

        update_pool(seeded_db, profit.id, expected={key: getattr(profit, key) for key in ("name", "pool_type", "note", "is_default")}, actor="pytest", is_default=False)
        assert profit.is_default is False


def test_seed_preserves_existing_order_type_and_number_sequence(db):
    from app.domain.foundation import DocumentSequence, OrderTypeDef

    seed_foundation(db, actor="pytest")
    definition = db.scalar(select(OrderTypeDef).where(OrderTypeDef.code == "HS"))
    sequence = db.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == definition.sequence_key))
    definition.name = "自定义回收名称"
    definition.is_active = False
    definition.sequence_prefix = "HSOLD"
    sequence.prefix = "HSOLD"
    sequence.current_value = 37
    db.flush()
    seed_foundation(db, actor="pytest")
    assert (definition.name, definition.is_active, sequence.current_value) == ("自定义回收名称", False, 37)
    assert (definition.sequence_prefix, sequence.prefix) == ("HSOLD", "HSOLD")


def test_pool_reorder_persists_and_rejects_stale_order(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.pools import create_pool
    first = create_pool(seeded_db, name="排序甲", actor="pytest")
    second = create_pool(seeded_db, name="排序乙", actor="pytest")
    original = seeded_client.get("/api/pools", headers=headers).json()
    ids = [item["id"] for item in original]
    reordered = list(ids)
    a, b = reordered.index(first.id), reordered.index(second.id)
    reordered[a], reordered[b] = reordered[b], reordered[a]
    response = seeded_client.put("/api/pools/order", json={"ids": reordered, "expected_ids": ids}, headers=headers)
    assert response.status_code == 200, response.text
    assert [item["id"] for item in seeded_client.get("/api/pools", headers=headers).json()] == reordered
    stale = seeded_client.put("/api/pools/order", json={"ids": ids, "expected_ids": ids}, headers=headers)
    assert stale.status_code == 409


def test_pool_type_can_be_configured_and_used(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    added = seeded_client.post("/api/option-sets/POOL_TYPE/items", json={"label": "项目款"}, headers=headers)
    assert added.status_code == 201, added.text
    item = next(option for option in added.json()["options"] if option["label"] == "项目款")
    created = seeded_client.post("/api/pools", json={"name": "项目账户", "pool_type": item["value"]}, headers=headers)
    assert created.status_code == 201, created.text
    options = added.json()["options"]
    disabled = [{**option, "disabled": True} if option["value"] == item["value"] else option for option in options]
    updated = seeded_client.put("/api/option-sets/POOL_TYPE", json={"options": disabled, "expected_options": options}, headers=headers)
    assert updated.status_code == 200, updated.text
    refused = seeded_client.post("/api/pools", json={"name": "停用类型账户", "pool_type": item["value"]}, headers=headers)
    assert refused.status_code in (400, 422)
    assert created.json()["pool_type"] == item["value"]
