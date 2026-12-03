"""DEPOSIT-01 对账契约：TestReconciliation 拆出（4 tests）。"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.errors import Validation
from app.shared.operation_operators import list_operation_operators
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.finance.reconciliation.create import create_reconciliation
from app.finance.reconciliation.resolve import resolve_reconciliation
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

TODAY = date(2026, 10, 4)


def _pool(seeded_db, code: str) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == code))
    assert pool is not None
    return pool


def _active_order(seeded_db) -> int:
    account = create_account(
        seeded_db,
        game_account=f"finance-active-{uuid4().hex[:10]}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        trade_date=TODAY,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal("500"),
        occurred_on=TODAY, actor="pytest",
    )
    return order.id


class TestReconciliation:
    @pytest.mark.parametrize("raw_ids", [[[1]], [0], [True], ["1"], [1.0], [2147483648]])
    def test_reconciliation_rejects_invalid_unmatched_flow_ids(
        self, seeded_db, seeded_client, headers, raw_ids
    ):
        invest = _pool(seeded_db, "pool_01")

        with pytest.raises(Validation, match="正整数"):
            create_reconciliation(
                seeded_db,
                pool_id=invest.id,
                reconciled_on=TODAY,
                account_label="招商银行卡",
                statement_balance=Decimal("0.00"),
                unmatched_flow_ids=raw_ids,
                actor="finance",
            )

        seeded_db.add(Cashflow(
            id=1, flow_no="SR00001", pool_id=invest.id, occurred_on=TODAY,
            category="OTHER", direction="IN", amount=Decimal("100.00"),
            created_by="pytest", updated_by="pytest",
        ))
        seeded_db.flush()
        response = seeded_client.post("/api/reconciliations", headers=headers, json={
            "pool_id": invest.id, "reconciled_on": TODAY.isoformat(),
            "statement_balance": "100.00", "unmatched_flow_ids": raw_ids,
        })
        assert response.status_code == 422, response.text
        assert response.json()["code"] == "VALIDATION_ERROR"

    def test_reconciliation_snapshots_difference_and_unmatched_flows(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        flow = Cashflow(
            flow_no="CF-RECON-1",
            pool_id=invest.id,
            occurred_on=TODAY,
            category="OTHER",
            direction="IN",
            amount=Decimal("100.00"),
            created_by="pytest",
            updated_by="pytest",
        )
        seeded_db.add(flow)
        seeded_db.flush()

        item = create_reconciliation(
            seeded_db,
            pool_id=invest.id,
            reconciled_on=TODAY,
            account_label="招商银行卡",
            statement_balance=Decimal("90.00"),
            unmatched_flow_ids=[flow.id],
            reason="银行手续费尚未入账",
            actor="finance",
            operator_user_ids=[1],
        )

        assert item.system_balance == Decimal("100.00")
        assert item.difference == Decimal("-10.00")
        assert item.unmatched_flow_ids == [flow.id]
        assert item.status == "OPEN"

        resolved = resolve_reconciliation(
            seeded_db, item.id, actor="finance", reason="已完成银行核对", operator_user_ids=[1]
        )
        assert resolved.status == "RESOLVED"
        assert resolved.resolved_by == "finance"

        with pytest.raises(Validation, match="已核销"):
            resolve_reconciliation(
                seeded_db, item.id, actor="finance", reason="重复核销"
            )

    def test_matching_pool_balance_is_closed_on_creation(self, seeded_client, seeded_db, headers):
        pool = _pool(seeded_db, "pool_01")
        payload = {"pool_id": pool.id, "reconciled_on": TODAY.isoformat(), "statement_balance": "0.00"}
        saved = seeded_client.post("/api/reconciliations", headers=headers, json=payload)
        assert saved.status_code == 201, saved.text
        item = saved.json()
        assert item["account_label"] == pool.name
        assert item["status"] == "RESOLVED" and item["auto_matched"]
        assert item["resolved_at"] is None and item["resolved_by"] is None
        assert [op["operation_key"] for op in item["operation_operators"]] == ["CREATE"]
        duplicate = seeded_client.post("/api/reconciliations", headers=headers, json={**payload, "account_label": "其他名称"})
        assert duplicate.status_code == 422 and "同一资金池" in duplicate.text
        assert seeded_client.post(f"/api/reconciliations/{item['id']}/resolve", headers=headers,
                                  json={"reason": "再次核销"}).status_code == 422

    def test_reconciliation_requires_reason_for_difference(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        with pytest.raises(Validation, match="差异原因"):
            create_reconciliation(
                seeded_db,
                pool_id=invest.id,
                reconciled_on=TODAY,
                account_label="银行卡",
                statement_balance=Decimal("1.00"),
                actor="finance",
            )

    def test_reconciliation_actions_persist_action_operators(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        item = create_reconciliation(
            seeded_db,
            pool_id=invest.id,
            reconciled_on=TODAY,
            statement_balance=Decimal("1.00"),
            reason="待核实",
            actor="pytest",
            operator_user_ids=[1, 2],
        )
        resolve_reconciliation(
            seeded_db,
            item.id,
            actor="pytest",
            reason="已完成核对",
            operator_user_ids=[2],
        )

        rows = list_operation_operators(
            seeded_db,
            entity_type="reconciliation",
            entity_id=item.id,
        )
        assert {row.operation_key: row.operator_user_ids for row in rows} == {
            "CREATE": [1, 2],
            "RESOLVE": [2],
        }


