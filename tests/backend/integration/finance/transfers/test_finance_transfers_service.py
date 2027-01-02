"""TRANSFER-01 资金划转两腿成对，共用 transfer_id。"""

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select, text

from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import AccountingAttribute, CashflowSourceType, Direction
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.form_config import OrderFormField
from app.finance.transfers import transfer_create
from app.finance.transfers import transfer_repair
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.overview.balances import pool_balance


def _pools(seeded_db):
    """按 code 取 system 池（等价于原 pool_accounts.get_pool）。"""
    invest = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    profit = seeded_db.scalar(select(Pool).where(Pool.code == "pool_02"))
    assert invest is not None and profit is not None, "种子池缺失"
    return invest, profit


def _seed_available_cash(seeded_db, pool):
    seeded_db.add(
        Cashflow(
            flow_no=f"TEST-IN-{pool.id}",
            pool_id=pool.id,
            occurred_on=date(2026, 10, 16),
            accounting_attribute=AccountingAttribute.SELF_REVENUE.value,
            category="OTHER",
            direction=Direction.IN.value,
            amount=to_money("100.00"),
            created_by="pytest",
            updated_by="pytest",
        )
    )
    seeded_db.flush()


def _make_single_side(seeded_db, *, source, target):
    """造一笔完整池间划转后删除 target 边，留下 source 单边记录。"""
    _seed_available_cash(seeded_db, source)
    result = transfer_create.create_transfer(
        seeded_db,
        source_pool_id=source.id,
        target_pool_id=target.id,
        amount=Decimal("10"),
        occurred_on=date(2026, 10, 17),
        actor="pytest",
    )
    in_flow = result["cashflows"][1]
    seeded_db.delete(in_flow)
    seeded_db.flush()
    return result["transfer_id"]


def test_create_transfer_rejects_same_pool(seeded_db):
    invest, _ = _pools(seeded_db)
    with pytest.raises(Validation, match="转出池与转入池不能相同"):
        transfer_create.create_transfer(
            seeded_db,
            source_pool_id=invest.id,
            target_pool_id=invest.id,
            amount=Decimal("10"),
            occurred_on=date(2026, 10, 17),
            actor="pytest",
        )


def test_create_transfer_allows_negative_source_balance(seeded_db):
    invest, profit = _pools(seeded_db)
    _seed_available_cash(seeded_db, invest)

    result = transfer_create.create_transfer(
        seeded_db,
        source_pool_id=invest.id,
        target_pool_id=profit.id,
        amount=Decimal("150"),
        occurred_on=date(2026, 10, 17),
        actor="pytest",
    )

    outgoing, incoming = result["cashflows"]
    assert (outgoing.flow_no, incoming.flow_no) == ("ZC00001", "SR00001")
    assert outgoing.source_id == incoming.source_id == result["transfer_id"]
    assert (outgoing.direction, incoming.direction) == (Direction.OUT.value, Direction.IN.value)
    assert outgoing.amount == incoming.amount == Decimal("150.00")
    assert pool_balance(seeded_db, invest.id)["available"] == Decimal("-50.00")
    assert pool_balance(seeded_db, profit.id)["available"] == Decimal("150.00")


def test_repair_transfer_rejects_unknown(seeded_db):
    with pytest.raises(NotFound, match="划转 .* 不存在"):
        transfer_repair.repair_transfer(
            seeded_db,
            "TRF-NOWHERE",
            counterpart_pool_id=1,
            actor="pytest",
            reason="r",
        )


def test_repair_transfer_rejects_same_counterpart_pool(seeded_db):
    invest, profit = _pools(seeded_db)
    tid = _make_single_side(seeded_db, source=invest, target=profit)
    with pytest.raises(Validation, match="修复对端资金账户不能与原资金账户相同"):
        transfer_repair.repair_transfer(
            seeded_db,
            tid,
            counterpart_pool_id=invest.id,
            actor="pytest",
            reason="r",
        )


def test_repair_transfer_ignores_retired_form_configuration(seeded_db):
    """修复不读取已下线表单，并保留原流水历史扩展值。"""
    invest, profit = _pools(seeded_db)
    tid = _make_single_side(seeded_db, source=invest, target=profit)
    seeded_db.add(OrderFormField(order_type_code="FUNDREPAIR", field_key="retired_required",
        label="旧必填", field_type="TEXT", required=True, is_custom=True, is_active=True,
        created_by="pytest", updated_by="pytest"))
    original = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == tid))
    original.form_extra = {"legacy_note": "保留"}
    seeded_db.flush()

    repaired = transfer_repair.repair_transfer(seeded_db, tid, counterpart_pool_id=profit.id,
        actor="pytest", reason="补齐")
    assert repaired["transfer_id"] == tid
    outgoing, incoming = repaired["cashflows"]
    assert (outgoing.direction, incoming.direction) == ("OUT", "IN")
    assert outgoing.amount == incoming.amount == Decimal("10.00")
    assert outgoing.form_extra == {"legacy_note": "保留"}
    assert incoming.form_extra is None
    with pytest.raises(Validation, match="已完整"):
        transfer_repair.repair_transfer(seeded_db, tid, counterpart_pool_id=profit.id,
            actor="pytest", reason="重复")


def test_repair_transfer_rejects_pool_not_visible_to_user(seeded_db):
    invest, profit = _pools(seeded_db)
    tid = _make_single_side(seeded_db, source=invest, target=profit)
    restricted = CurrentUser(
        id=999,
        username="restricted",
        roles=(),
        permissions=frozenset(),
        pool_ids=frozenset(),
        owner_scope="SELF",
    )
    with pytest.raises(NotFound, match="资金账户不存在"):
        transfer_repair.repair_transfer(
            seeded_db,
            tid,
            counterpart_pool_id=profit.id,
            actor="pytest",
            reason="r",
            user=restricted,
        )


def test_repair_transfer_completes_in_direction_single_side(seeded_db):
    """单边剩余行为 IN 方向时，补齐的边应为 OUT 方向（覆盖 elif 分支）。"""
    invest, profit = _pools(seeded_db)
    _seed_available_cash(seeded_db, invest)
    result = transfer_create.create_transfer(
        seeded_db,
        source_pool_id=invest.id,
        target_pool_id=profit.id,
        amount=Decimal("10"),
        occurred_on=date(2026, 10, 17),
        actor="pytest",
    )
    # 删除 OUT 边，只留下 IN 方向的单边记录
    seeded_db.delete(result["cashflows"][0])
    seeded_db.flush()
    repaired = transfer_repair.repair_transfer(
        seeded_db,
        result["transfer_id"],
        counterpart_pool_id=invest.id,
        actor="pytest",
        reason="补回缺失的 OUT 边",
    )
    assert repaired["transfer_id"] == result["transfer_id"]
    assert len(repaired["cashflows"]) == 2
    repaired_flow = repaired["cashflows"][1]
    assert repaired_flow.direction == Direction.OUT.value
    assert repaired_flow.pool_id == invest.id


def test_repair_transfer_rejects_multiple_rows_same_transfer(seeded_db):
    """同一 transfer_id 出现第三行（非 0/1/2 行）应命中 len(rows) != 1 防御分支。"""
    invest, profit = _pools(seeded_db)
    _seed_available_cash(seeded_db, invest)
    result = transfer_create.create_transfer(
        seeded_db,
        source_pool_id=invest.id,
        target_pool_id=profit.id,
        amount=Decimal("10"),
        occurred_on=date(2026, 10, 17),
        actor="pytest",
    )
    tid = result["transfer_id"]
    third = Cashflow(
        flow_no=f"{tid}-THIRD",
        pool_id=profit.id,
        occurred_on=date(2026, 10, 17),
        direction=Direction.OUT.value,
        amount=to_money("10"),
        source_type=CashflowSourceType.TRANSFER.value,
        source_id=tid,
    )
    seeded_db.add(third)
    seeded_db.flush()
    with pytest.raises(Validation, match="不是单边记录"):
        transfer_repair.repair_transfer(
            seeded_db,
            tid,
            counterpart_pool_id=profit.id,
            actor="pytest",
            reason="r",
        )


def test_repair_transfer_rejects_invalid_direction(seeded_db):
    """单边记录方向既非 IN 也非 OUT（脏数据）应命中 else 防御分支。

    PostgreSQL 没有 SQLite 的 `PRAGMA ignore_check_constraints`，CHECK 也不能像外键
    那样靠 `session_replication_role` 绕开，只能把方向约束摘掉、灌完脏行再戴回。
    戴回会全表校验，所以 finally 里先删脏行再 ADD CONSTRAINT——否则 ADD 自己就失败。
    """
    invest, profit = _pools(seeded_db)
    bad_tid = "TRF-BAD-DIR"
    bad_flow_no = f"{bad_tid}-BAD"
    check_name = "ck_cashflow_cashflow_direction_valid"
    seeded_db.execute(text(f"ALTER TABLE cashflow DROP CONSTRAINT {check_name}"))
    try:
        bad = Cashflow(
            flow_no=bad_flow_no,
            pool_id=invest.id,
            occurred_on=date(2026, 10, 17),
            accounting_attribute=AccountingAttribute.INTERNAL_TRANSFER.value,
            category="TRANSFER",
            direction="ZZ",
            amount=to_money("10"),
            source_type=CashflowSourceType.TRANSFER.value,
            source_id=bad_tid,
        )
        seeded_db.add(bad)
        seeded_db.flush()
        with pytest.raises(Validation, match="单边划转方向无效"):
            transfer_repair.repair_transfer(
                seeded_db,
                bad_tid,
                counterpart_pool_id=profit.id,
                actor="pytest",
                reason="r",
            )
    finally:
        # 先清脏行再加回约束：ADD CONSTRAINT 会全表校验，表里留着 direction='ZZ'
        # 的行会让它直接失败。约束一旦丢不回，后续所有用例都失去这层保护。
        seeded_db.execute(text("DELETE FROM cashflow WHERE flow_no = :flow_no"), {"flow_no": bad_flow_no})
        seeded_db.commit()
        seeded_db.execute(
            text(
                f"ALTER TABLE cashflow ADD CONSTRAINT {check_name} "
                "CHECK (direction IN ('IN', 'OUT'))"
            )
        )
        seeded_db.commit()


TODAY = date(2026, 10, 4)


class TestTransferApi:
    def test_legacy_transfer_shows_saved_operators_without_rewriting_flow(self, seeded_client, seeded_db, headers):
        source, target = _pools(seeded_db)
        result = transfer_create.create_transfer(
            seeded_db, source_pool_id=source.id, target_pool_id=target.id, amount="42",
            occurred_on=TODAY, actor="admin", operator_user_ids=[2],
        )
        for row in result["cashflows"]:
            row.operator_user_ids = None
        seeded_db.commit()
        response = seeded_client.get("/api/cashflows", headers=headers)
        assert response.status_code == 200
        matching = [row for row in response.json()["items"] if row["source_id"] == result["transfer_id"]]
        assert [row["operator_user_ids"] for row in matching] == [[2], [2]]
        seeded_db.expire_all()
        assert all(row.operator_user_ids is None for row in result["cashflows"])

    def test_selected_operators_follow_both_transfer_flows(self, seeded_client, seeded_db, headers):
        source, target = _pools(seeded_db)
        response = seeded_client.post("/api/transfers", json={
            "source_pool_id": source.id, "target_pool_id": target.id, "amount": "50",
            "occurred_on": TODAY.isoformat(), "operator_user_ids": [2],
        }, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert response.status_code == 201, response.text
        payload = response.json()
        assert payload["operator"] == "admin"
        assert [row["operator_user_ids"] for row in payload["cashflows"]] == [[2], [2]]
        seeded_db.expire_all()
        rows = seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == payload["transfer_id"])).all()
        assert [(row.created_by, row.operator_user_ids) for row in rows] == [("admin", [2]), ("admin", [2])]

    def test_create_transfer_posts_symmetric_internal_cashflows(
        self, seeded_client, seeded_db, headers
    ):
        invest, profit = _pools(seeded_db)
        create_cashflow(
            seeded_db,
            pool_id=invest.id,
            occurred_on=TODAY,
            direction="IN",
            accounting_attribute="SELF_REVENUE",
            category="OTHER",
            amount="200.00",
            actor="pytest",
        )
        source_before = pool_balance(seeded_db, invest.id)
        target_before = pool_balance(seeded_db, profit.id)

        response = seeded_client.post(
            "/api/transfers",
            json={
                "source_pool_id": invest.id,
                "target_pool_id": profit.id,
                "amount": "125.50",
                "occurred_on": TODAY.isoformat(),
                "note": "补充买号资金",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )

        assert response.status_code == 201, response.text
        payload = response.json()
        assert payload["amount"] == "125.50"
        assert payload["operator"] == "admin"
        assert payload["created_at"]
        assert len(payload["cashflows"]) == 2
        assert {row["direction"] for row in payload["cashflows"]} == {"IN", "OUT"}
        assert len({row["source_id"] for row in payload["cashflows"]}) == 1
        assert all(Decimal(row["amount"]) == Decimal("125.50") for row in payload["cashflows"])
        source_balance = pool_balance(seeded_db, invest.id)
        target_balance = pool_balance(seeded_db, profit.id)
        assert source_balance["available"] == source_before["available"] - Decimal("125.50")
        assert target_balance["available"] == target_before["available"] + Decimal("125.50")
        assert source_balance["transfer_in"] == Decimal("0.00")
        assert source_balance["transfer_out"] == Decimal("125.50")
        assert target_balance["transfer_in"] == Decimal("125.50")
        assert target_balance["transfer_out"] == Decimal("0.00")
        assert source_balance["available"] + target_balance["available"] == (
            source_before["available"] + target_before["available"]
        )

    def test_transfer_service_respects_pool_scope(self, seeded_db):
        scoped_finance = CurrentUser.build(
            id=3,
            username="scoped-finance",
            roles=["FINANCE"],
            owner_scope="SELF",
            pool_ids=frozenset({1}),
        )
        with pytest.raises(NotFound, match="资金账户不存在"):
            transfer_create.create_transfer(
                seeded_db,
                source_pool_id=2,
                target_pool_id=1,
                amount=Decimal("10"),
                occurred_on=TODAY,
                actor="scoped-finance",
                user=scoped_finance,
            )

    def test_repair_transfer_endpoint_only_adds_missing_side(self, seeded_client, seeded_db, headers):
        invest, profit = _pools(seeded_db)
        seeded_db.add(
            Cashflow(
                flow_no="TR-REPAIR-API-OUT",
                pool_id=invest.id,
                occurred_on=TODAY,
                category="TRANSFER",
                direction="OUT",
                amount=Decimal("45"),
                source_type=CashflowSourceType.TRANSFER.value,
                source_id="TR-REPAIR-API",
                created_by="pytest",
                updated_by="pytest",
            )
        )
        seeded_db.flush()

        rejected = seeded_client.post(
            "/api/transfers/TR-REPAIR-API/repair",
            json={"counterpart_pool_id": profit.id, "reason": "补齐对端流水", "form_extra": {"legacy_note": "旧字段"}},
            headers=headers,
        )
        assert rejected.status_code == 422
        assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == "TR-REPAIR-API")).all()) == 1

        response = seeded_client.post(
            "/api/transfers/TR-REPAIR-API/repair",
            json={
                "counterpart_pool_id": profit.id,
                "reason": "补齐对端流水",
                "operator_user_ids": [2],
            },
            headers=headers,
        )
        assert response.status_code == 200, response.text
        assert len(response.json()["cashflows"]) == 2

        rows = seeded_db.scalars(
            select(Cashflow).where(
                Cashflow.source_type == CashflowSourceType.TRANSFER.value,
                Cashflow.source_id == "TR-REPAIR-API",
            )
        ).all()
        assert len(rows) == 2
        assert {row.pool_id for row in rows} == {invest.id, profit.id}
        assert {row.direction for row in rows} == {"IN", "OUT"}
        assert {row.amount for row in rows} == {Decimal("45.00")}
        assert {row.direction: row.operator_user_ids for row in rows} == {"OUT": None, "IN": [2]}

        with pytest.raises(Validation, match="已完整"):
            transfer_repair.repair_transfer(
                seeded_db,
                "TR-REPAIR-API",
                counterpart_pool_id=profit.id,
                actor="finance",
                reason="重复修复",
            )


def test_transfer_rollback_after_audit_allows_same_key_retry(seeded_client, seeded_db, headers, monkeypatch):
    from sqlalchemy.orm import sessionmaker

    from app.core import database
    from app.domain.foundation import AuditLog, IdempotencyRecord

    # 保留夹具外层事务，每次请求使用真实 get_db 和独立的会话保存点。
    sessions = sessionmaker(bind=seeded_db.connection(), join_transaction_mode="create_savepoint", autoflush=False)
    monkeypatch.delitem(seeded_client.app.dependency_overrides, database.get_db)
    monkeypatch.setattr(database, "get_session_factory", lambda: sessions)
    key = uuid4().hex
    keyed = {**headers, "Idempotency-Key": key}
    payload = {"source_pool_id": 1, "target_pool_id": 2, "amount": "10", "occurred_on": "2026-11-17"}

    def snapshot(db):
        balances = tuple(pool_balance(db, pool)["available"] for pool in (1, 2))
        flows = set(db.execute(select(Cashflow.source_id, Cashflow.pool_id, Cashflow.direction,
                                      Cashflow.amount, Cashflow.id).where(Cashflow.source_type == "TRANSFER")))
        audits = set(db.execute(select(AuditLog.entity_id, AuditLog.id).where(AuditLog.action == "TRANSFER_CREATE")))
        keys = db.scalars(select(IdempotencyRecord.id).where(IdempotencyRecord.key == key)).all()
        return balances, flows, audits, keys

    before = snapshot(seeded_db)

    def fail_after_audit(db, *, entity_id, **kwargs):
        db.flush()
        _, flows, audits, _ = snapshot(db)
        assert sum(row.source_id == entity_id for row in flows) == 2
        assert any(row.entity_id == entity_id for row in audits)
        raise Validation("模拟划转操作人写入失败")

    with monkeypatch.context() as fault:
        fault.setattr(transfer_create, "upsert_operation_operators", fail_after_audit)
        failed = seeded_client.post("/api/transfers", headers=keyed, json=payload)
        assert failed.status_code == 422 and "模拟划转操作人写入失败" in failed.text
    with sessions() as reader:
        assert snapshot(reader) == before

    saved = seeded_client.post("/api/transfers", headers=keyed, json=payload)
    assert saved.status_code == 201, saved.text
    replay = seeded_client.post("/api/transfers", headers=keyed, json=payload)
    assert replay.status_code == 201 and replay.json() == saved.json()
    transfer_id = saved.json()["transfer_id"]
    with sessions() as reader:
        balances, flows, audits, keys = snapshot(reader)
    assert balances == (before[0][0] - 10, before[0][1] + 10)
    assert sorted(tuple(row[:4]) for row in flows - before[1]) == [
        (transfer_id, 1, "OUT", Decimal("10.00")), (transfer_id, 2, "IN", Decimal("10.00")),
    ]
    assert [row.entity_id for row in audits - before[2]] == [transfer_id]
    assert len(keys) == 1


@pytest.mark.parametrize("reason", ["amount", "date", "deleted"])
def test_transfer_pair_anomaly_remains_visible_in_detail(seeded_client, seeded_db, headers, reason):
    """自查异常不得显示为正常配对，已删除的对端须人工核查且不能再补录。"""
    from datetime import timedelta
    from app.core.time import now_second

    a, b = _pools(seeded_db)
    result = transfer_create.create_transfer(seeded_db, source_pool_id=a.id, target_pool_id=b.id,
                                             occurred_on=date.today(), amount=Decimal("50"), actor="pytest")
    source, target = result["cashflows"]
    if reason == "amount":
        target.amount = Decimal("51")
    elif reason == "date":
        target.occurred_on -= timedelta(days=1)
    else:
        target.deleted_at = now_second()
    seeded_db.commit()
    checks = seeded_client.get("/api/reconciliations/internal-check", headers=headers).json()["items"]
    assert source.flow_no in next(row["invalid_transfer_flows"] for row in checks if row["pool_id"] == a.id)
    row = seeded_client.get("/api/cashflows", params={"flow_no": source.flow_no}, headers=headers).json()["items"][0]
    assert row["transfer_pair_state"] == "ambiguous" and row["transfer_peer"] is None
    assert row["transfer_pair_issue"] == reason
    from app.settings.auth.session import get_current_user
    scoped = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], pool_ids=frozenset({a.id}))
    seeded_client.app.dependency_overrides[get_current_user] = lambda: scoped
    try:
        limited = seeded_client.get("/api/cashflows", params={"flow_no": source.flow_no}, headers=headers).json()["items"][0]
        assert limited["transfer_pair_state"] == "restricted"
        assert limited["transfer_pair_issue"] is None and limited["transfer_peer"] is None
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)
    if reason == "deleted":
        response = seeded_client.post(f"/api/transfers/{result['transfer_id']}/repair", headers=headers,
                                      json={"counterpart_pool_id": b.id, "reason": "补录"})
        assert response.status_code == 422 and "人工核查" in response.text
        assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == result["transfer_id"])).all()) == 2


@pytest.mark.parametrize("included,convert,expected", [
    (True, False, 100), (False, False, 150), (True, True, 100), (False, True, 50),
])
def test_repair_requires_same_day_count_confirmation(seeded_client, seeded_db, headers, included, convert, expected):
    """补齐单边划转须确认实盘是否已包含，未确认不写流水，已计入不能再增余额。"""
    from app.finance.reconciliation.create import create_reconciliation

    source, target = _pools(seeded_db)
    day = date.today()
    result = transfer_create.create_transfer(seeded_db, source_pool_id=source.id, target_pool_id=target.id,
                                             amount=Decimal("50"), occurred_on=day, actor="pytest")
    if convert:
        source, target = target, source
    seeded_db.delete(result["cashflows"][0 if convert else 1])
    seeded_db.flush()
    item = create_reconciliation(seeded_db, pool_id=target.id, reconciled_on=day, actor="pytest",
                                 statement_balance="100", expected_system_balance=Decimal("0"),
                                 adjust_balance=not convert, reason="实盘")
    original = list(item.calibration_flow_ids)
    seeded_db.commit()
    url = f"/api/transfers/{result['transfer_id']}/repair"
    data = {"counterpart_pool_id": target.id, "reason": "核实回单"}
    rejected = seeded_client.post(url, headers=headers, json=data)
    assert rejected.status_code == 422, rejected.text
    assert rejected.json()["details"]["field"] == "included_in_count"
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.pool_id == target.id)) is None
    repaired = seeded_client.post(url, headers=headers, json={**data, "included_in_count": included})
    assert repaired.status_code == 200, repaired.text
    assert len(repaired.json()["cashflows"]) == 2
    if convert:
        assert pool_balance(seeded_db, target.id)["available"] == -50
        path = f"/api/reconciliations/{item.id}"
        preview = seeded_client.get(path + "/calibration-preview", headers=headers).json()
        assert Decimal(preview["projected_balance"]) == expected
        assert seeded_client.post(path + "/calibrate", headers=headers, json=preview).status_code == 200
    assert pool_balance(seeded_db, target.id)["available"] == expected
    overview = seeded_client.get("/api/finance/overview", headers=headers).json()
    assert Decimal(overview["available"]) == expected + (50 if convert else -50)
    assert item.calibration_flow_ids == original


@pytest.mark.parametrize("anomaly", ["empty", "spaces", "extra_deleted"])
def test_transfer_check_requires_unambiguous_source(seeded_client, seeded_db, headers, anomaly):
    """无有效划转编号或同编号另有已删除流水时，自查和详情均应提示异常，余额只计有效收支。"""
    from app.core.time import now_second

    source, target = _pools(seeded_db)
    result = transfer_create.create_transfer(
        seeded_db, source_pool_id=source.id, target_pool_id=target.id,
        occurred_on=date.today(), amount=Decimal("50"), actor="pytest",
    )
    outgoing, incoming = result["cashflows"]
    if anomaly == "extra_deleted":
        seeded_db.add(Cashflow(
            flow_no="SR99999", pool_id=target.id, occurred_on=date.today(), direction="IN",
            source_type="TRANSFER", source_id=result["transfer_id"], accounting_attribute="INTERNAL_TRANSFER",
            category="TRANSFER", amount=Decimal("50"), deleted_at=now_second(), created_by="pytest", updated_by="pytest",
        ))
    else:
        outgoing.source_id = incoming.source_id = "" if anomaly == "empty" else "   "
    seeded_db.commit()

    checks = seeded_client.get("/api/reconciliations/internal-check", headers=headers).json()["items"]
    for flow, expected in ((outgoing, -50), (incoming, 50)):
        account = next(row for row in checks if row["pool_id"] == flow.pool_id)
        assert Decimal(account["system_balance"]) == Decimal(account["calculated_balance"]) == expected
        assert not account["matched"] and account["invalid_transfer_flows"] == [flow.flow_no]
        detail = seeded_client.get("/api/cashflows", params={"flow_no": flow.flow_no}, headers=headers).json()["items"][0]
        assert detail["transfer_pair_state"] == ("ambiguous" if anomaly == "extra_deleted" else "missing")
        assert detail["transfer_peer"] is None


def test_repair_transfer_never_trims_into_another_transfer(seeded_client, seeded_db, headers):
    """单边划转编号含首尾空白时不能去掉空白后补录到另一笔划转，两个账户余额均保持不变。"""
    source, target = _pools(seeded_db)
    number = _make_single_side(seeded_db, source=source, target=target)
    padded = Cashflow(
        flow_no="ZC99999", pool_id=source.id, occurred_on=date.today(), direction="OUT",
        source_type="TRANSFER", source_id=f" {number}", accounting_attribute="INTERNAL_TRANSFER",
        category="TRANSFER", amount=Decimal("80"), created_by="pytest", updated_by="pytest",
    )
    seeded_db.add(padded)
    seeded_db.commit()
    before = [pool_balance(seeded_db, pool.id)["available"] for pool in (source, target)]
    response = seeded_client.post(f"/api/transfers/%20{number}/repair", headers=headers,
                                  json={"counterpart_pool_id": target.id, "reason": "核对历史单边划转"})
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert [pool_balance(seeded_db, pool.id)["available"] for pool in (source, target)] == before
    detail = seeded_client.get("/api/cashflows", params={"flow_no": padded.flow_no}, headers=headers).json()["items"][0]
    assert detail["transfer_pair_state"] == "ambiguous" and detail["transfer_peer"] is None


@pytest.mark.parametrize("defect", ["missing", "amount", "date", "pool", "direction", "deleted", "blank"])
def test_rollup_audit_rejects_broken_transfer_pair(seeded_db, defect):
    """即使触发器已同步汇总，原始划转本身有误仍须报错。"""
    from datetime import timedelta

    from sqlalchemy.exc import DBAPIError

    from _repo import REPO_ROOT
    from app.core.time import now_second

    script = (REPO_ROOT / "scripts/ops/check_cashflow_rollups.sql").read_text(encoding="utf-8")
    # 只运行仓库中的检查体，沿用用例事务，避免脚本外层 ROLLBACK 清掉测试夹具。
    audit = text(script[script.index("DO $audit$"):script.index("ROLLBACK;")])
    a, b = _pools(seeded_db)
    result = transfer_create.create_transfer(
        seeded_db, source_pool_id=a.id, target_pool_id=b.id,
        occurred_on=date.today(), amount=Decimal("50"), actor="pytest",
    )
    source, target = result["cashflows"]
    seeded_db.flush()
    seeded_db.execute(audit)
    if defect == "missing":
        seeded_db.delete(target)
    elif defect == "amount":
        target.amount += Decimal("0.01")
    elif defect == "date":
        target.occurred_on -= timedelta(days=1)
    elif defect == "pool":
        target.pool_id = source.pool_id
    elif defect == "direction":
        target.direction = source.direction
    elif defect == "deleted":
        target.deleted_at = now_second()
    else:
        source.source_id = target.source_id = " "
    seeded_db.flush()
    with pytest.raises(DBAPIError, match="划转配对异常"):
        with seeded_db.begin_nested():
            seeded_db.execute(audit)
