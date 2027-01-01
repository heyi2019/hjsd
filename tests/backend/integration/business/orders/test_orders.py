"""ORDER-01 tests/backend/test_orders：订单、事件、现金流派生（A01 / A02 / A03）。"""
from __future__ import annotations

from uuid import uuid4

from datetime import date

from app.business.inventory.account_create import create_account
from app.core.errors import ErrorCode
from app.domain.trade_models.order import OrderEvent

TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)


class TestOrdersApi:
    def test_invalid_money_input_returns_business_422(self, seeded_client, seeded_db, headers):
        account = create_account(
            seeded_db,
            game_account="api-invalid-money",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        created = seeded_client.post(
            "/api/orders",
            json={"form_extra": {"business_responsible_ids": [1]},
                "order_type": "HS",
                "trade_date": TODAY.isoformat(),
                "account_id": account.id,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 201, created.text

        response = seeded_client.post(
            f"/api/orders/{created.json()['id']}/events",
            json={
                "pool_id": 1,
                "event_type": "BUY",
                "amount": "-1.00",
                "occurred_on": TODAY.isoformat(),
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )

        assert response.status_code == 422
        assert response.json()["code"] == ErrorCode.VALIDATION_ERROR

    def test_recovery_purchase_and_sale_post_inventory_and_cashflows(self, seeded_client, seeded_db, headers):
        from sqlalchemy import select
        from app.domain.trade_models.cashflow import Cashflow
        from integration.business.orders.order_flow_test_data import _customer

        seller = _customer(seeded_db, "卖家甲")
        buyer = _customer(seeded_db, "买家乙")
        account = create_account(
            seeded_db,
            game_account="api-sale-account",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        seeded_db.commit()
        created = seeded_client.post(
            "/api/orders",
            json={"form_extra": {"business_responsible_ids": [1]},
                "order_type": "HS",
                "trade_date": TODAY.isoformat(),
                "account_id": account.id,
                "customer_roles": [
                    {"customer_id": seller.id, "role": "SELLER"},
                    {"customer_id": buyer.id, "role": "BUYER"},
                ],
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 201
        order = created.json()
        assert order["order_no"] == "HS0001"
        assert order["account_id"] == account.id
        assert order["status"] == "ACTIVE"

        buy = seeded_client.post(
            f"/api/orders/{order['id']}/events",
            json={
                "pool_id": 1,
                "event_type": "BUY",
                "amount": "1000.00",
                "occurred_on": TODAY.isoformat(),
                "portion": "PRINCIPAL",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert buy.status_code == 201

        event = seeded_client.post(
            f"/api/orders/{order['id']}/events",
            json={
                "pool_id": 1,
                "event_type": "SELL",
                "amount": "1400.00",
                "occurred_on": TODAY.isoformat(),
                "portion": "PROFIT",
                "reason": "买家确认收款",
                "note": "售出动作备注",
                "bound_phone": "13900000000",
                "bound_phone_owner": "李四",
                "operator_user_ids": [1],
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert event.status_code == 201
        body = event.json()
        assert body["cashflow_no"] == "SR00001"
        assert body["event"]["event_type"] == "SELL"
        assert body["event"]["reason"] == "买家确认收款"
        assert body["event"]["note"] == "售出动作备注"
        assert body["event"]["form_extra"] == {
            "sale_mode": "FULL",
            "bound_phone": "13900000000",
            "bound_phone_owner": "李四",
        }
        assert body["event"]["offset_event_id"] is None
        assert body["event"]["created_at"]
        assert body["event"]["posted_at"]
        assert seeded_db.get(OrderEvent, body["event"]["id"]).operator_user_ids == [1]
        seeded_db.refresh(account)
        assert (account.cost_amount, account.status) == (1000, "SOLD")
        events = seeded_db.scalars(
            select(OrderEvent).where(OrderEvent.order_id == order["id"]).order_by(OrderEvent.id)
        ).all()
        assert [item.event_type for item in events] == ["BUY", "SELL"]
        assert events[0].event_no == "HS0001-EV-BUY-01"
        assert events[0].event_no != events[1].event_no
        flows = seeded_db.scalars(
            select(Cashflow).where(Cashflow.order_id == order["id"]).order_by(Cashflow.id)
        ).all()
        assert [
            (row.flow_no, row.source_id, row.pool_id, row.direction, row.accounting_attribute, row.amount)
            for row in flows
        ] == [
            ("ZC00001", events[0].event_no, 1, "OUT", "SELF_DIRECT_COST", 1000),
            ("SR00001", events[1].event_no, 1, "IN", "SELF_REVENUE", 1400),
        ]

    def test_viewer_cannot_post_event(self, seeded_client, headers, viewer_headers):
        order = seeded_client.post(
            "/api/orders",
            json={"form_extra": {"business_responsible_ids": [1]}, "order_type": "HS", "trade_date": TODAY.isoformat()},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        ).json()
        response = seeded_client.post(
            f"/api/orders/{order['id']}/events",
            json={
                "pool_id": 1,
                "event_type": "SELL",
                "amount": "100.00",
                "occurred_on": TODAY.isoformat(),
                "portion": "PROFIT",
            },
            headers={**viewer_headers, "Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 403
        assert response.json()["code"] == ErrorCode.PERMISSION_DENIED
