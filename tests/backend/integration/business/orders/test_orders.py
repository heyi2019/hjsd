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
            json={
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

    def test_create_order_and_post_event(self, seeded_client, seeded_db, headers):
        account = create_account(
            seeded_db,
            game_account="api-sale-account",
            business_mode="SELF",
            inventory_type="RECOVERY",
            actor="pytest",
        )
        created = seeded_client.post(
            "/api/orders",
            json={
                "order_type": "HS",
                "trade_date": TODAY.isoformat(),
                "account_id": account.id,
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 201
        order = created.json()
        assert order["order_no"] == "HS0001"
        assert order["account_id"]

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

    def test_viewer_cannot_post_event(self, seeded_client, headers, viewer_headers):
        order = seeded_client.post(
            "/api/orders",
            json={"order_type": "HS", "trade_date": TODAY.isoformat()},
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
