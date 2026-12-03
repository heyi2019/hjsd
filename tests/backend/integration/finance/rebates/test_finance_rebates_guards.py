"""DEPOSIT-01 返点与流水守卫契约：TestRebateGuards + TestCashflowLifecycle。"""

from __future__ import annotations

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.enums import CashflowSourceType
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow
from app.finance.rebate.rebate_access import list_rebates
from app.finance.rebate.rebate_create import create_rebate
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.finance.balances import pool_balance
from app.operations.reports.monthly_pnl import monthly_pnl_report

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


class TestRebateGuards:
    def test_rebate_type_is_required_and_closed(self, seeded_db):
        order_id = _active_order(seeded_db)

        with pytest.raises(Validation, match="返点类型必须为"):
            create_rebate(
                seeded_db,
                source_order_id=order_id,
                rebate_type="UNSPECIFIED",
                amount=Decimal("100"),
                collected_on=TODAY,
                actor="pytest",
            )

    def test_rebate_type_uses_created_source_order(self, seeded_db):
        order = create_order(
            seeded_db,
            order_type="DG",
            trade_date=TODAY,
            actor="pytest",
        )

        record = create_rebate(
            seeded_db,
            source_order_id=order.id,
            rebate_type="SELL",
            amount=Decimal("100"),
            collected_on=TODAY,
            actor="pytest",
        )
        assert record.rebate_type == "SELL"


    def test_source_order_notfound(self, seeded_db):
        with pytest.raises(Validation) as exc:
            create_rebate(
                seeded_db, source_order_id=999999, amount=Decimal("100"),
                collected_on=TODAY, actor="pytest",
            )
        assert "来源订单" in str(exc.value)


    def test_list_rebates_filters_by_source_order(self, seeded_db):
        first = _active_order(seeded_db)
        second = _active_order(seeded_db)
        create_rebate(
            seeded_db, source_order_id=first, rebate_type="BUY", amount=Decimal("100"),
            collected_on=TODAY, actor="pytest",
        )
        create_rebate(
            seeded_db, source_order_id=second, rebate_type="BUY", amount=Decimal("200"),
            collected_on=TODAY, actor="pytest",
        )
        by_order = list_rebates(seeded_db, source_order_id=second)
        assert [item.amount for item in by_order] == [Decimal("200.00")]
        assert len(list_rebates(seeded_db)) == 2


class TestCashflowLifecycle:
    def test_manual_cashflow_counts_into_balance_immediately(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        before = pool_balance(seeded_db, invest.id)

        flow = create_cashflow(
            seeded_db,
            pool_id=invest.id,
            occurred_on=TODAY,
            direction="OUT",
            category="OPERATING",
            amount=Decimal("120.00"),
            actor="pytest",
            note="平台运营费",
        )
        assert not hasattr(flow, "status")
        after = pool_balance(seeded_db, invest.id)
        assert after["expense"] == before["expense"] + Decimal("120.00")
        assert after["cash_balance"] == before["cash_balance"] - Decimal("120.00")

    def test_manual_cashflow_can_be_reversed_once(self, seeded_db):
        invest = _pool(seeded_db, "pool_01")
        flow = create_cashflow(
            seeded_db,
            pool_id=invest.id,
            occurred_on=TODAY,
            direction="OUT",
            category="OPERATING",
            amount=Decimal("60.00"),
            actor="pytest",
            note="可冲销费用",
        )
        reversal = reverse_cashflow(
            seeded_db, flow.id, reversed_on=TODAY, actor="finance", reason="重复付款"
        )
        assert reversal.source_type == CashflowSourceType.REVERSAL.value
        assert reversal.source_id == flow.flow_no
        assert not hasattr(reversal, "status")
        assert pool_balance(seeded_db, invest.id)["cash_balance"] == 0

        with pytest.raises(Validation, match="已冲销"):
            reverse_cashflow(
                seeded_db, flow.id, reversed_on=TODAY, actor="finance", reason="再次冲销"
            )

        monthly = monthly_pnl_report(seeded_db)
        assert monthly["items"] == []


def test_rebate_receipt_cannot_be_voided_through_generic_cashflow_reversal(seeded_client, seeded_db, headers):
    order_id = _active_order(seeded_db)
    rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY",
                           amount="50", collected_on=TODAY, actor="pytest")
    from app.domain.trade_models.order import OrderEvent
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))

    response = seeded_client.post(f"/api/cashflows/{flow.id}/reverse", headers=headers,
                                  json={"reversed_on": TODAY.isoformat(), "reason": "尝试作废返点"})
    assert response.status_code == 422, response.text
    assert "返点不可冲销" in response.text
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no)) is None
    assert rebate.amount == Decimal("50.00")


class TestRebateApi:
    def test_scoped_operator_cannot_write_rebate_for_other_order(
        self, seeded_client, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        headers = {"Authorization": f"Bearer {build_access_token(scoped)}"}
        other_order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="other", owner_id=8
        )

        response = seeded_client.post(
            "/api/rebates",
            json={
                "source_order_id": other_order.id,
                "amount": "10",
                "collected_on": TODAY.isoformat(),
                "rebate_type": "BUY",
            },
            headers={**headers, "Idempotency-Key": "foreign-order-rebate"},
        )
        assert response.status_code == 404

    def test_rebate_service_respects_order_scope_when_user_is_supplied(
        self, seeded_db
    ):
        scoped = CurrentUser.build(
            id=9, username="operator", roles=["OPERATOR"], owner_scope="SELF"
        )
        foreign_order = create_order(
            seeded_db, order_type="HS", trade_date=TODAY, actor="other", owner_id=8
        )
        with pytest.raises(NotFound):
            create_rebate(
                seeded_db,
                source_order_id=foreign_order.id,
                amount=Decimal("10"),
                collected_on=TODAY,
                actor="operator",
                user=scoped,
            )

    def test_list_rebates_endpoint(self, seeded_client, seeded_db, headers):
        order_id = _active_order(seeded_db)
        create_rebate(
            seeded_db, source_order_id=order_id, rebate_type="BUY", amount=Decimal("100"),
            collected_on=TODAY, actor="pytest", channel="买号返点",
            note="回收买号返点",
        )
        response = seeded_client.get("/api/rebates", headers=headers)
        assert response.status_code == 200, response.text
        assert len(response.json()) == 1
        assert response.json()[0]["rebate_no"].startswith("HS")
        assert "rebate_group_no" not in response.json()[0]
        assert response.json()[0]["channel"] == "买号返点"
        assert response.json()[0]["note"] == "回收买号返点"
        assert response.json()[0]["operator"] == "pytest"
        assert response.json()[0]["created_at"]

    def test_rebate_operator_names_match_cashflow_for_multiple_employees(self, seeded_client, seeded_db, headers):
        from app.domain.users import User

        order_id = _active_order(seeded_db)
        first, second = (seeded_db.get(User, uid) for uid in (1, 2))
        first.display_name, second.display_name = "小轩", "小红"
        rebate = create_rebate(seeded_db, source_order_id=order_id, rebate_type="BUY", amount="50",
                               collected_on=TODAY, actor="登记账号", operator_user_ids=[2, 1])
        second.is_active = False
        seeded_db.commit()

        listed = seeded_client.get("/api/rebates", params={"source_order_id": order_id}, headers=headers)
        detail = seeded_client.get(f"/api/rebates/{rebate.id}", headers=headers)
        flows = seeded_client.get(f"/api/orders/{order_id}/cashflow-details?scope=all", headers=headers)
        assert listed.status_code == detail.status_code == flows.status_code == 200
        flow = next(row for row in flows.json() if row["rebate_id"] == rebate.id)
        for row in (listed.json()[0], detail.json(), flow):
            assert row["operator"] == "小红、小轩"
            assert row["operator_user_ids"] == [2, 1]

    def test_create_rebate_endpoint(self, seeded_client, seeded_db, headers):
        order_id = _active_order(seeded_db)
        response = seeded_client.post(
            "/api/rebates",
            json={
                "source_order_id": order_id,
                "amount": "300",
                "collected_on": TODAY.isoformat(),
                "rebate_type": "BUY",
                "channel": "WECHAT",
            },
            headers={**headers, "Idempotency-Key": "create-rebate"},
        )
        assert response.status_code == 201, response.text
        assert response.json()["source_order_id"] == order_id
        assert response.json()["rebate_type"] == "BUY"
        assert response.json()["channel"] == "WECHAT"
