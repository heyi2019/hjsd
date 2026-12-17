"""API-01 accounts 账号台账契约测试（ACC-01）。

与 test_installments_finance_integration.py 的分工：后者覆盖跨业务联动；
本文件补空标识/重复建档校验、查询 404 与状态过滤、库存成本汇总
（只统计在库与分期中），以及库存台账服务。
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import select

from app.domain.foundation import Pool
from app.business.inventory.account_create import create_account
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.rebate.rebate_create import create_rebate
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.profiles.customer_ops.writes import create_customer

TODAY = date(2026, 10, 4)

def _account(seeded_db, game_account: str, **kwargs):
    inventory_type = kwargs.get("inventory_type", "RECOVERY")
    kwargs.setdefault(
        "business_mode",
        "DISTRIBUTION" if inventory_type in {"PICKUP", "CONSIGNMENT"} else "SELF",
    )
    kwargs.setdefault("inventory_type", inventory_type)
    return create_account(
        seeded_db, game_account=game_account, actor="pytest", **kwargs
    )

def _invest_pool(seeded_db) -> Pool:
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    assert pool is not None
    return pool

def _buy(seeded_db, account, amount="500"):
    order = create_order(
        seeded_db, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal(amount),
        occurred_on=TODAY, actor="pytest",
    )
    return order


class TestAccountsApi:
    def test_execution_detail_includes_source_order(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "detail-acc")
        order = _buy(seeded_db, account, amount="300")

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        assert response.json()["account"]["source_order_no"] == order.order_no


    def test_order_execution_detail_uses_event_context(self, seeded_client, seeded_db, headers):
        """详情路由必须把事件上下文中的汇总输入传给财务汇总器。"""
        account = _account(seeded_db, "detail-context")
        order = _buy(seeded_db, account, amount="300")

        order_response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert order_response.status_code == 200, order_response.text
        assert order_response.json()["finance_summary"]["total_expense"] == "300.00"


    def test_execution_detail_includes_order_linked_standalone_cashflows(
        self, seeded_client, seeded_db, headers
    ):
        account = _account(seeded_db, "detail-standalone-flow-acc")
        order = _buy(seeded_db, account, amount="300")
        pool = _invest_pool(seeded_db)
        flow = create_cashflow(
            seeded_db,
            pool_id=pool.id,
            occurred_on=TODAY,
            direction="OUT",
            category="OTHER",
            amount=Decimal("12"),
            order_id=order.id,
            note="订单关联的独立支出",
            actor="pytest",
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        order_payload = next(
            item for item in response.json()["orders"] if item["order_id"] == order.id
        )
        assert order_payload["cashflows"] == [
            {
                "flow_no": flow.flow_no,
                "pool_id": pool.id,
                "pool_name": pool.name,
                "occurred_on": TODAY.isoformat(),
                "occurred_at": order_payload["cashflows"][0]["occurred_at"],
                "direction": "OUT",
                "category": "OTHER",
                "amount": "12.00",
                "note": "订单关联的独立支出",
                "operator": "-",
                "operator_user_ids": None,
            }
        ]


    def test_execution_detail_includes_minute_timestamps(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "detail-time-acc")
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
        )
        event, _ = post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount=Decimal("300"),
            occurred_on=TODAY,
            actor="pytest",
            reason="核验回收成本",
            note="带理由的买入动作",
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        order_payload = response.json()["orders"][0]
        event_payload = order_payload["events"][0]
        assert order_payload["order_no"] == order.order_no
        assert datetime.fromisoformat(order_payload["created_at"])
        assert datetime.fromisoformat(event_payload["occurred_at"])
        assert datetime.fromisoformat(event_payload["created_at"])
        assert datetime.fromisoformat(event_payload["posted_at"])
        assert event_payload["reason"] == "核验回收成本"
        assert event_payload["offset_event_id"] is None
        assert event_payload["id"] == event.id


    def test_execution_detail_includes_consign_platform(self, seeded_client, seeded_db, headers):
        account = _account(
            seeded_db,
            "detail-platform-acc",
            business_mode="DISTRIBUTION",
            inventory_type="CONSIGNMENT",
        )
        platform = create_counterparty(
            seeded_db, display_name="寄售平台A", type="PLATFORM", actor="pytest"
        )
        order = create_order(
            seeded_db,
            order_type="DG",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
            counterparty_roles=[(platform.id, "PLATFORM")],
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        assert response.json()["orders"][0]["order_no"] == order.order_no
        assert response.json()["orders"][0]["counterparties"] == [
            {"id": platform.id, "display_name": "寄售平台A", "role": "PLATFORM"}
        ]


    def test_execution_detail_includes_customer_participants(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "detail-customer-party-acc")
        customer = create_customer(seeded_db, display_name="买家A", actor="pytest")
        seller = create_customer(seeded_db, display_name="卖家B", actor="pytest")
        order = create_order(
            seeded_db,
            order_type="HS",
            trade_date=TODAY,
            actor="pytest",
            account_id=account.id,
            customer_roles=[(customer.id, "BUYER"), (seller.id, "SELLER")],
        )

        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        assert response.json()["orders"][0]["customers"] == [
            {"id": customer.id, "display_name": "买家A", "role": "BUYER"},
            {"id": seller.id, "display_name": "卖家B", "role": "SELLER"},
        ]


    def test_execution_detail_includes_rebate_amount(self, seeded_client, seeded_db, headers):
        account = _account(seeded_db, "detail-rebate-acc")
        order = _buy(seeded_db, account, amount="300")
        rebate = create_rebate(
            seeded_db,
            pool_id=1, source_order_id=order.id,
            amount=Decimal("300"),
            collected_on=TODAY,
            rebate_type="BUY",
            channel="买号返点",
            actor="pytest",
        )
        response = seeded_client.get(
            f"/api/orders/{order.id}/execution-detail", headers=headers
        )

        assert response.status_code == 200, response.text
        assert "extra_fields" not in response.json()["orders"][0]
        rebate_event = next(event for event in response.json()["orders"][0]["events"] if event["event_type"] == "REBATE")
        assert response.json()["orders"][0]["rebates"] == [{
            "id": rebate.id,
            "rebate_no": rebate.rebate_no,
            "rebate_type": "BUY",
            "channel": "买号返点",
            "amount": "300.00",
            "collected_on": TODAY.isoformat(),
            "collected_at": rebate_event["occurred_at"],
        }]
        finance_rows = response.json()["detail_view"]["finance_rows"]
        assert [row["type"] for row in finance_rows] == ["回收成本", "返点收入"]
        assert finance_rows[1]["event_id"] == rebate_event["id"]
        assert finance_rows[1]["amount"] == "300.00"
        execution_rows = response.json()["detail_view"]["execution_rows"]
        assert [row["action"] for row in execution_rows] == ["回收入库"]
