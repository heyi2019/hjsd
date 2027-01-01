"""API-01 订单 HTTP API 契约：建单、详情、权限与幂等。"""

from __future__ import annotations

from integration.business.orders.order_contract_test_data import _order, _scoped_user

from datetime import date, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.shared.audit import record_audit
from app.core.security import CurrentUser, DEV_USERS
from app.core.tokens import build_access_token
from app.domain.enums import (
    AuditAction)
from app.business.installments.creation import create as inst_create
from app.finance.rebates.rebate_create import create_rebate
from app.finance.rebates.rebates import update_rebate
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.event_scenarios import HistoricalEvent
from app.business.orders.event_processing.events import post_event
from app.business.orders.router_outputs.detail import _order_details_output
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import OrderEvent
from app.domain.attachments import Attachment

D = date(2026, 10, 4)


class TestOrdersApi:

    def test_rebate_time_matches_detail_and_batch_when_audit_recovers_event_link(self, seeded_db, seeded_client, headers):
        order = _order(seeded_db, order_type="DG")
        rebate = create_rebate(seeded_db, pool_id=1, source_order_id=order.id, rebate_type="SELL", amount="12", collected_on=D, actor="pytest")
        update_rebate(seeded_db, rebate.id, collected_at=datetime(2026, 10, 4, 14, 30), actor="pytest")
        event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no))
        event.source_id = None
        rebate.created_at = datetime(2026, 10, 4, 8, 0)
        seeded_db.commit()
        response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
        assert response.status_code == 200
        assert response.json()["rebates"][0]["collected_at"] == "2026-10-04T14:30:00"
        user = CurrentUser.build(id=1, username="pytest", roles=["ADMIN"])
        assert _order_details_output(seeded_db, [order], user)[0].rebates[0].collected_at == datetime(2026, 10, 4, 14, 30)

    def test_employee_cannot_post_sale_or_consignment_events(self, seeded_client, seeded_db):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest", account_snapshot={"game_account": "permission-sale", "game_type": "王者荣耀"})
        seeded_db.commit()
        before_events = seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id)).all()
        before_flows = seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)).all()
        before_status = order.status
        headers = {"X-Dev-User": "employee"}
        sale = seeded_client.post(f"/api/orders/{order.id}/stock-sale", headers={**headers, "Idempotency-Key": uuid4().hex}, json={"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()})
        listing = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "event_type": "OPERATE", "operation_type": "CONSIGNMENT", "occurred_on": D.isoformat(),
        })
        assert sale.status_code == listing.status_code == 403
        seeded_db.expire_all()
        assert order.status == before_status
        assert seeded_db.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order.id)).all() == before_events
        assert seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == order.id)).all() == before_flows

    def test_event_pool_code_is_available_without_matching_cashflow_and_respects_scope(self, seeded_db):
        from app.domain.foundation import Pool

        pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
        order = _order(seeded_db)
        event, flow = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=D,
                                 actor="pytest", pool_id=pool.id, history=HistoricalEvent(cashflows_supplied=True))
        assert flow is None
        admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
        restricted = CurrentUser.build(id=2, username="operator", roles=["OPERATOR"], owner_scope="SELF", pool_ids=frozenset())
        admin_event = next(item for item in _order_details_output(seeded_db, [order], admin)[0].events if item.event_no == event.event_no)
        restricted_event = next(item for item in _order_details_output(seeded_db, [order], restricted)[0].events if item.event_no == event.event_no)
        assert admin_event.import_pool_code == pool.code
        assert restricted_event.pool_id is None
        assert restricted_event.import_pool_code is None

    def test_batch_details_match_individual_detail_with_and_without_finance_permission(self, seeded_db):
        first, second = _order(seeded_db), _order(seeded_db)
        post_event(seeded_db, first.id, pool_id=1, event_type="BUY", amount="100.00", occurred_on=D, actor="pytest", operator_user_ids=[9])
        post_event(seeded_db, second.id, pool_id=1, event_type="BUY", amount="200.00", occurred_on=D, actor="pytest", operator_user_ids=[1])
        installment = Installment(inst_no="PARITY-INSTALLMENT", order_id=first.id, contract_type="STOCK_SALE", periods=1, created_by="pytest", updated_by="pytest")
        seeded_db.add(installment)
        seeded_db.flush()
        seeded_db.add(InstallmentSchedule(installment_id=installment.id, period_no=1, due_on=D))
        seeded_db.add(Attachment(entity_type="order", entity_id=second.order_no,
                                 file_name="a.png", storage_key="parity-test", content_type="image/png", size_bytes=1, sha256="a" * 64))
        seeded_db.flush()
        for roles in (["ADMIN"], ["EMPLOYEE"], ["VIEWER"]):
            user = CurrentUser.build(id=1, username="pytest", roles=roles)
            expected = [_order_details_output(seeded_db, [order], user)[0].model_dump(mode="json") for order in (first, second)]
            actual = [item.model_dump(mode="json") for item in _order_details_output(seeded_db, [first, second], user)]
            assert actual == expected

    def test_order_role_payload_requires_the_matching_participant_id(
        self, seeded_client, headers
    ):
        response = seeded_client.post(
            "/api/orders",
            json={"form_extra": {"business_responsible_ids": [1]},
                "order_type": "HS",
                "trade_date": D.isoformat(),
                "customer_roles": [{"role": "SELLER"}],
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 422, response.text

    @pytest.mark.parametrize(
        ("kind", "extra"), [("HS", {}), ("TH", {"account_snapshot": {"game_account": "th-snapshot-api"}})],
    )
    def test_creation_rejects_flat_account_with_or_without_snapshot(
        self, seeded_client, headers, kind, extra
    ):
        created = seeded_client.post(
            "/api/orders",
            json={
                "order_type": kind,
                "trade_date": D.isoformat(),
                **extra,
                "game_account": "th-flat-api",
            },
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 422, created.text
        assert any(
            error["field"] == "game_account"
            for error in created.json()["details"]["errors"]
        )

    def test_generic_event_endpoint_rejects_rebate_without_financial_chain(self, seeded_client, seeded_db, headers):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=D, actor="pytest")
        seeded_db.commit()
        response = seeded_client.post(
            f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "REBATE", "amount": "10", "occurred_on": D.isoformat()},
        )
        assert response.status_code == 422
        assert "返点登记" in response.text
        obsolete = seeded_client.post(
            f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"event_type": "OPERATE", "operation_type": "IMAGE", "rebate_type": "BUY", "occurred_on": D.isoformat()},
        )
        assert obsolete.status_code == 422
        assert obsolete.json()["details"]["errors"] == [
            {"field": "rebate_type", "msg": "该字段不受支持，请刷新后重试"}
        ]
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id)) is None
        assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id)) is None

    @pytest.mark.parametrize(
        ("kind", "key", "value"),
        [
            ("TH", "extra_values", {}),
            ("DG", "listing_price", "1200.00"),
            ("DG", "service_fee", "120.00"),
            ("DG", "expected_settlement_date", "2026-10-20"),
        ],
    )
    def test_creation_rejects_each_retired_order_field(self, seeded_client, headers, kind, key, value):
        response = seeded_client.post(
            "/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex},
            json={"order_type": kind, "trade_date": D.isoformat(), key: value},
        )
        assert response.status_code == 422, response.text
        assert response.json()["details"]["errors"] == [
            {"field": key, "msg": "该字段不受支持，请刷新后重试"}
        ]

    def test_retired_order_update_and_cancel_order_api(self, seeded_client, seeded_db, headers):
        from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

        create_order_form_field(seeded_db, order_type_code="ORDERCANC", field_key="receipt",
                                label="取消凭据", required=True, actor="pytest")
        seeded_db.commit()
        created = seeded_client.post(
            "/api/orders",
            json={"form_extra": {"business_responsible_ids": [1]}, "order_type": "HS", "trade_date": D.isoformat()},
            headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert created.status_code == 201, created.text
        assert "owner_id" not in created.json()
        order_id = created.json()["id"]

        updated = seeded_client.patch(
            f"/api/orders/{order_id}",
            json={"note": "接口补充备注"},
            headers=headers,
        )
        assert updated.status_code == 405, updated.text

        edited = seeded_client.patch(
            f"/api/orders/{order_id}/execution-edit",
            json={"events": [], "orders": [{"order_id": order_id, "note": "接口补充备注", "expected": {"note": created.json()["note"]}}]},
            headers=headers,
        )
        assert edited.status_code == 200, edited.text
        detail = seeded_client.get(f"/api/orders/{order_id}", headers=headers)
        assert detail.status_code == 200, detail.text
        assert detail.json()["note"] == "接口补充备注"

        for scope in ("ORDERCANC", "REFUND"):
            invalid = seeded_client.post(
                f"/api/orders/{order_id}/cancel",
                json={"reason": "接口撤单", "form_extra_scope": scope, "form_extra": {"receipt": "凭据"}},
                headers=headers,
            )
            assert invalid.status_code == 422, invalid.text
            assert "form_extra_scope" in invalid.text
        assert seeded_client.get(f"/api/orders/{order_id}", headers=headers).json()["status"] == "ACTIVE"
        missing = seeded_client.post(f"/api/orders/{order_id}/cancel", json={"reason": "接口撤单"}, headers=headers)
        assert missing.status_code == 422, missing.text
        assert "取消凭据" in missing.text
        cancelled = seeded_client.post(
            f"/api/orders/{order_id}/cancel",
            json={"reason": "接口撤单", "form_extra": {"receipt": "凭据"}},
            headers=headers,
        )
        assert cancelled.status_code == 200, cancelled.text
        assert cancelled.json()["status"] == "CANCELLED"
        assert cancelled.json()["form_extra"]["receipt"] == "凭据"
        deleted = seeded_client.delete(f"/api/orders/{order_id}", headers=headers)
        assert deleted.status_code == 405, deleted.text
        retained = seeded_client.get(f"/api/orders/{order_id}", headers=headers)
        assert retained.status_code == 200, retained.text
        assert retained.json()["status"] == "CANCELLED"
        assert retained.json()["form_extra"]["receipt"] == "凭据"

    def test_scoped_user_cannot_assign_created_order_to_other_owner(
        self, seeded_client, seeded_db
    ):
        user = _scoped_user()
        scoped_headers = {"Authorization": f"Bearer {build_access_token(user)}"}
        response = seeded_client.post(
            "/api/orders",
            json={
                "order_type": "HS",
                "trade_date": D.isoformat(),
                "owner_id": 1,
            },
            headers={**scoped_headers, "Idempotency-Key": uuid4().hex},
        )
        assert response.status_code == 422, response.text
        assert "owner_id" in response.text

    def test_list_and_get_endpoints(self, seeded_client, seeded_db, headers):
        order = _order(seeded_db)
        post_event(
            seeded_db, order.id, pool_id=1, event_type="BUY", amount="100.00",
            occurred_on=D, actor="pytest",
        )
        listed = seeded_client.get(
            "/api/orders", params={"order_type": "HS", "status": "ACTIVE"},
            headers=headers,
        )
        assert listed.status_code == 200, listed.text
        assert [item["order_no"] for item in listed.json()["items"]] == [order.order_no]

        fetched = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
        assert fetched.status_code == 200
        assert fetched.json()["id"] == order.id
        assert len(fetched.json()["events"]) == 1
        assert fetched.json()["events"][0]["event_type"] == "BUY"
        assert fetched.json()["events"][0]["operator"] == "种子用户1"

        missing = seeded_client.get("/api/orders/999999", headers=headers)
        assert missing.status_code == 404

    def test_detail_cashflows_use_their_own_operator_even_when_the_source_is_missing(
        self, seeded_client, seeded_db, headers
    ):
        order = _order(seeded_db)
        buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100.00", occurred_on=D,
                            actor="login-auditor", operator_user_ids=[9])
        sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="200.00", occurred_on=D,
                             actor="pytest", operator_user_ids=[1])
        response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
        assert response.status_code == 200, response.text
        result = response.json()
        event_operators = {event["event_no"]: event["operator"] for event in result["events"]}
        flow_operators = {flow["source_id"]: flow["operator"] for flow in result["cashflows"]}
        assert flow_operators[buy.event_no] == event_operators[buy.event_no] == "种子用户9"
        assert flow_operators[sell.event_no] == event_operators[sell.event_no] != "-"

        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == buy.event_no))
        flow.source_id = "MISSING-EVENT"
        sell_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == sell.event_no))
        sell_flow.operator_user_ids = [9]
        seeded_db.flush()
        response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
        assert response.status_code == 200, response.text
        flow_operators = {item["source_id"]: item["operator"] for item in response.json()["cashflows"]}
        assert flow_operators["MISSING-EVENT"] == "种子用户9"
        assert flow_operators[sell.event_no] == "种子用户9" != event_operators[sell.event_no]
        flow.operator_user_ids = None
        seeded_db.flush()
        response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)
        assert next(item for item in response.json()["cashflows"] if item["source_id"] == "MISSING-EVENT")["operator"] == "-"

    def test_order_detail_aggregates_finance_installment_and_audit(
        self, seeded_client, seeded_db, headers
    ):
        order = _order(seeded_db)
        request_id = "order-detail-trace-20261017"
        record_audit(
            seeded_db,
            action=AuditAction.ORDER_CREATE,
            entity_type="order",
            entity_id=order.order_no,
            actor="pytest",
            request_id=request_id,
        )
        post_event(
            seeded_db,
            order.id,
            pool_id=1, event_type="BUY",
            amount="100.00",
            occurred_on=D,
            actor="pytest",
        )
        rebate = create_rebate(
            seeded_db,
            pool_id=1, source_order_id=order.id,
            rebate_type="BUY",
            amount="100.00",
            collected_on=D,
            actor="pytest",
        )
        installment = inst_create.create_installment(
            seeded_db,
            order_id=order.id,
            contract_type="STOCK_SALE",
            principal="100.00",
            periods=1,
            per_period="100.00",
            first_due_on=D,
            actor="pytest",
        )

        response = seeded_client.get(f"/api/orders/{order.id}", headers=headers)

        assert response.status_code == 200, response.text
        body = response.json()
        assert body["cashflows"][0]["source_type"] == "ORDER_EVENT"
        assert body["cashflows"][0]["flow_no"]
        assert body["rebates"][0]["id"] == rebate.id
        assert body["installment"]["id"] == installment.id
        assert any(item["period_no"] == 1 for item in body["installment_schedule"])
        assert sum(item["request_id"] == request_id for item in body["audit"]) == 1

    def test_pool_balance_endpoint_scope_forbidden(self, seeded_client, viewer_headers):
        # viewer 有 finance.read 但无池授权 → 越权池返回 404（不泄露存在性）
        response = seeded_client.get("/api/pools/1/balance", headers=viewer_headers)
        assert response.status_code == 404
        assert "资金账户不存在" in response.json()["message"]


def test_order_cashflow_idempotency_is_per_order(seeded_client, seeded_db, headers):
    first_order, second_order = _order(seeded_db), _order(seeded_db)
    payload = {"pool_id": 1, "occurred_on": D.isoformat(), "direction": "IN",
               "category": "OTHER", "amount": "100", "note": "订单幂等"}
    request_headers = {**headers, "Idempotency-Key": "order-cashflow"}
    path = f"/api/orders/{first_order.id}/cashflows"
    first = seeded_client.post(path, json=payload, headers=request_headers)
    assert first.is_success, first.text
    seeded_db.flush()
    confirmed = seeded_client.post(path + "/confirmation", json=payload, headers=request_headers)
    assert confirmed.status_code == 200 and confirmed.json() == first.json()
    changed = seeded_client.post(path + "/confirmation", json={**payload, "amount": "99"}, headers=request_headers)
    assert changed.status_code == 200 and changed.json() is None
    replay = seeded_client.post(path, json=payload, headers=request_headers)
    conflict = seeded_client.post(path, json={**payload, "amount": "101"}, headers=request_headers)
    another = seeded_client.post(f"/api/orders/{second_order.id}/cashflows", json=payload, headers=request_headers)
    missing = seeded_client.post(path, json=payload, headers=headers)
    assert first.status_code == replay.status_code == another.status_code == 201
    assert first.json() == replay.json()
    assert first.json()["id"] != another.json()["id"]
    assert conflict.status_code == 409
    assert missing.status_code == 422
    assert len(seeded_db.scalars(select(Cashflow).where(Cashflow.note == "订单幂等")).all()) == 2


def test_order_event_retry_replays_and_different_key_is_new_operation(seeded_client, seeded_db, headers):
    from app.domain.trade_models.order import OrderEvent

    order = _order(seeded_db)
    payload = {"pool_id": 1, "event_type": "BUY", "amount": "100", "occurred_on": D.isoformat(), "note": "事件幂等"}
    path = f"/api/orders/{order.id}/events"
    key = {**headers, "Idempotency-Key": "event-one"}
    missing = seeded_client.post(path, json=payload, headers=headers)
    assert missing.status_code == 422
    first = seeded_client.post(path, json=payload, headers=key)
    replay = seeded_client.post(path, json=payload, headers=key)
    conflict = seeded_client.post(path, json={**payload, "amount": "101"}, headers=key)
    other = seeded_client.post(path, json=payload, headers={**headers, "Idempotency-Key": "event-two"})
    assert first.status_code == replay.status_code == other.status_code == 201
    assert first.json() == replay.json()
    assert first.json()["event"]["id"] != other.json()["event"]["id"]
    assert conflict.status_code == 409
    assert len(seeded_db.scalars(select(OrderEvent).where(OrderEvent.note == "事件幂等")).all()) == 2
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == order.id)).all()
    assert len(flows) == 2
    assert {flow.flow_no for flow in flows} == {first.json()["cashflow_no"], other.json()["cashflow_no"]}
    assert all(flow.amount == Decimal("100.00") for flow in flows)


@pytest.mark.parametrize("explicit_pool", [False, True])
def test_stock_sale_retry_rechecks_pool_access(seeded_db, seeded_client, headers, explicit_pool):
    from app.business.orders.actions.stock_sale_schema import StockSaleIn
    from app.business.orders.routers.order_events_router import stock_sale
    from app.core.errors import NotFound

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest", account_snapshot={"game_account": f"sale-replay-access-{explicit_pool}"})
    admin = DEV_USERS["admin"]
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [admin.id]}
    seeded_db.commit()
    payload = {"amount": "100", "occurred_on": D.isoformat()}
    if explicit_pool:
        payload["pool_id"] = 1
        missing = seeded_client.post(f"/api/orders/{order.id}/stock-sale", json=payload, headers=headers)
        assert missing.status_code == 422
    key = "sale-replay-access"
    response = seeded_client.post(f"/api/orders/{order.id}/stock-sale", json=payload, headers={**headers, "Idempotency-Key": key})
    if not explicit_pool:
        assert response.status_code == 422 and "pool_id" in response.text
        return
    assert response.status_code == 201, response.text
    url = f"/api/orders/{order.id}/stock-sale"
    replay = seeded_client.post(url, json=payload, headers={**headers, "Idempotency-Key": key})
    assert replay.status_code == 201, replay.text
    assert replay.json()["event"]["id"] == response.json()["event"]["id"]
    assert seeded_db.scalars(select(OrderEvent.id).where(
        OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL",
    )).all() == [response.json()["event"]["id"]]
    revoked = CurrentUser(id=admin.id, username=admin.username, roles=(), permissions=admin.permissions, owner_scope="SELF")
    with pytest.raises(NotFound, match="资金"):
        stock_sale(order.id, StockSaleIn(**payload), seeded_db, revoked, idempotency_key=key)


def test_order_confirmation_is_read_only_and_matches_original_snapshot(seeded_client, seeded_db, headers):
    keyed = {**headers, "Idempotency-Key": uuid4().hex}
    payload = {"form_extra": {"business_responsible_ids": [1]}, "order_type": "TH", "trade_date": D.isoformat(), "account_snapshot": {"game_account": "confirm-order"}}
    check = "/api/orders/confirmation"
    before = seeded_client.post(check, headers=keyed, json=payload)
    assert before.status_code == 200 and before.json() is None
    created = seeded_client.post("/api/orders", headers=keyed, json=payload)
    assert created.status_code == 201, created.text
    seeded_db.flush()
    body = created.json()
    assert body["account_snapshot"] == payload["account_snapshot"]
    account = seeded_db.get(Account, body["account_id"])
    assert account is not None and account.stock_no
    assert account.game_account == payload["account_snapshot"]["game_account"]
    confirmed = seeded_client.post(check, headers=keyed, json=payload)
    assert confirmed.status_code == 200 and confirmed.json()["id"] == created.json()["id"]
    changed = seeded_client.post(check, headers=keyed, json={**payload, "account_snapshot": {"game_account": "different"}})
    assert changed.status_code == 200 and changed.json() is None
