"""API-01 orders 顶层集成契约：建单/事件/DB 约束（ORD-01/02、FIN-01/03）。

按 class 拆分后的保留文件：仅含模块级 test 函数与共享 helper。
其余 class 分别在 test_orders_create_validation / query_contract /
account_effects / api 四个文件。
"""

from __future__ import annotations

from integration.business.orders.order_contract_test_data import _order

import base64
from io import BytesIO

from PIL import Image
from datetime import date, datetime
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from app.core.errors import Validation
from app.domain.enums import (
    OrderStatus)
from app.business.inventory.account_create import create_account
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.form_config import OrderFormField
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.orders.router_outputs.list_payload import order_list_payload

D = date(2026, 10, 4)


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_account_evidence_mixed_media_roundtrip(seeded_client, headers, order_type):
    files = ["data:image/png;base64,eA==", "data:video/mp4;base64,AAAAFGZ0eXBpc29t"]
    created = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
        "account_snapshot": {"game_account": f"mixed-{order_type}", "has_secondary": True,
                             "wallet_realname": "Y", "secondary_images": files, "wallet_realname_images": files[::-1]},
    })
    assert created.status_code == 201, created.text
    url = f"/api/orders/{created.json()['id']}/execution-detail"
    for previews in (True, False):
        response = seeded_client.get(url, headers=headers, params={"image_previews": previews})
        assert response.status_code == 200, response.text
        account = response.json()["account"]
        assert account["secondary_images"] == files
        assert account["wallet_realname_images"] == files[::-1]


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_creation_proof_required_and_download(seeded_client, seeded_db, headers, order_type, tmp_path, monkeypatch):
    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    field = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": order_type, "field_key": "business_proof_images", "label": "业务凭证", "required": True,
    })
    assert field.status_code in (200, 201), field.text
    assert not field.json()["is_custom"]
    payload = {"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
               "account_snapshot": {"game_account": f"proof-{order_type}"}}

    def submit(**extra):
        return seeded_client.post("/api/orders", json={**payload, **extra},
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    missing = submit(form_extra={"business_proof_images": "fake"})
    assert missing.status_code == 422 and "业务凭证" in missing.text
    image = BytesIO()
    Image.new("RGB", (2, 2)).save(image, "PNG")
    encoded = "data:image/png;base64," + base64.b64encode(image.getvalue()).decode()
    assert submit(business_proof_images=[encoded] * 4).status_code == 422
    # seeded_client 复用会话，模拟生产 get_db 在请求失败时的回滚。
    failed = seeded_db.begin_nested()
    assert submit(business_proof_images=[encoded, "ZmFrZQ=="]).status_code == 422
    failed.rollback()
    assert not list(tmp_path.iterdir())
    # Chromium MediaRecorder 生成的 16×16 纯色 WebM。
    video = (
        "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAFFEU2bdLlNu4tTq4QVSalmU6yBbk"
        "27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCATPsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
        "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYQ/gAAATYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuut"
        "eBAXPFh8AbmiubfjWDgQFV7oEBhoVWX1ZQOOCdsIEQuoEQU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAA"
        "AFPngQCgzqGjgQAAABACAJ0BKhAAEAAABwiFhYiZhIgBJBAAYGsA/v+6/0B1oaampO6BAaWfEAIAnQEqEAAQAAAHCI"
        "WFiJmEiAEkEABgawD+/7qDABxTu2uNu4uzgQC3hveBAfGB1A=="
    )
    created = submit(business_proof_images=[encoded, "data:video/webm;base64," + video])
    assert created.status_code == 201, created.text
    files = seeded_client.get("/api/attachments", headers=headers, params={
        "entity_type": "order", "entity_id": created.json()["order_no"],
    }).json()["items"]
    assert len(files) == 2
    expected = {"业务凭证-1.png": ("image/png", image.getvalue()), "业务凭证-2.webm": ("video/webm", base64.b64decode(video))}
    for file in files:
        mime, content = expected[file["file_name"]]
        assert file["content_type"] == mime
        assert seeded_client.get(f"/api/attachments/{file['id']}/download", headers=headers).content == content


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_order_types_create_account_and_cancel(seeded_client, headers, order_type):
    created = seeded_client.post(
        "/api/orders",
        json={"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
              "account_snapshot": {"game_account": f"cancel-{order_type}"}},
        headers={**headers, "Idempotency-Key": uuid4().hex},
    )
    assert created.status_code == 201, created.text
    order = created.json()
    assert order["order_type"] == order_type
    assert order["account_id"]
    audit = seeded_client.get(
        "/api/audit-logs", headers=headers,
        params={"entity_type": "order", "entity_id": order["order_no"], "action": "ORDER_CREATE"},
    )
    assert audit.status_code == 200, audit.text
    assert any(
        row["entity_type"] == "order" and row["entity_id"] == order["order_no"]
        and row["action"] == "ORDER_CREATE"
        for row in audit.json()["items"]
    )
    cancelled = seeded_client.post(
        f"/api/orders/{order['id']}/cancel", json={"reason": "测试取消"}, headers=headers,
    )
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "CANCELLED"


@pytest.mark.parametrize(("order_type", "key", "role"), [("HS", "customer_source", "SELLER"), ("DG", "dg_customer_source", "CONSIGNOR"), ("TH", "supplier_source", "PEER")])
def test_party_source_required_follows_configuration(seeded_client, seeded_db, headers, order_type, key, role):
    field = OrderFormField(order_type_code=order_type, field_key=key, label="来源", field_type="SELECT", required=True,
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    party = {"display_name": "无来源客户", "role": role}
    if order_type == "TH":
        party["type"] = "PEER"
    payload = {"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
        "counterparty_input" if order_type == "TH" else "customer_input": party}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    if order_type == "TH":
        from app.customers.counterparty.counterparties import create_counterparty

        supplier = create_counterparty(seeded_db, display_name="历史同行", type="PEER", actor="pytest")
        seeded_db.commit()
        selected = {**payload, "counterparty_input": {
            **party, "display_name": supplier.display_name, "resolution": {"action": "USE", "record_id": supplier.id},
        }}
        reused = seeded_client.post("/api/orders", json=selected, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert reused.status_code == 201, reused.text
        field.required_when = {"field": "trade_date", "op": "filled"}
        seeded_db.commit()
        linked = seeded_client.post("/api/orders", json={
            "order_type": "TH", "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
            "counterparty_roles": [{"counterparty_id": supplier.id, "role": "PEER"}],
        }, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert linked.status_code == 201, linked.text
        seeded_db.refresh(supplier)
        assert supplier.source is None
        conditional = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
        assert conditional.status_code == 422 and conditional.json()["details"]["field_key"] == key
        field.required_when = None
    field.required = False
    seeded_db.commit()
    saved = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 201, saved.text


def test_th_supplier_configuration_allows_later_link(seeded_client, seeded_db, headers, viewer_headers):
    from app.customers.counterparty.counterparties import create_counterparty
    field = OrderFormField(order_type_code="TH", field_key="supplier_nickname", label="供货方", field_type="TEXT", required=True,
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    supplier = create_counterparty(seeded_db, display_name="补关联供货方", type="PEER", actor="pytest")
    seeded_db.commit()
    payload = {"order_type": "TH", "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]}}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    field.required = False
    seeded_db.commit()
    created = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert created.status_code == 201, created.text
    order_id = created.json()["id"]
    assert seeded_client.get(f"/api/orders/{order_id}/ledger-row", headers=headers).json()["supplier_linked"] is False
    forbidden = seeded_client.post(f"/api/orders/{order_id}/counterparty-roles", headers=viewer_headers, json={"counterparty_id": supplier.id, "role": "PEER"})
    assert forbidden.status_code == 403
    linked = seeded_client.post(f"/api/orders/{order_id}/counterparty-roles", headers=headers, json={"counterparty_id": supplier.id, "role": "PEER"})
    assert linked.status_code == 200, linked.text
    repeated = seeded_client.post(f"/api/orders/{order_id}/counterparty-roles", headers=headers, json={"counterparty_id": supplier.id, "role": "PEER"})
    assert repeated.status_code == 200, repeated.text
    row = seeded_client.get(f"/api/orders/{order_id}/ledger-row", headers=headers).json()
    assert row["supplier_linked"] is True and row["supplier_name"] == "补关联供货方"


@pytest.mark.parametrize(("order_type", "role"), [("HS", "SELLER"), ("DG", "CONSIGNOR")])
def test_order_customer_configuration_allows_later_link(seeded_client, seeded_db, headers, order_type, role):
    from app.customers.profiles.customer_ops.writes import create_customer
    field = OrderFormField(order_type_code=order_type, field_key="customer_id", label="客户", field_type="SELECT", required=True,
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    customer = create_customer(seeded_db, display_name="补关联客户", actor="pytest")
    seeded_db.commit()
    payload = {"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]}}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    field.required = False
    seeded_db.commit()
    created = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert created.status_code == 201, created.text
    order_id = created.json()["id"]
    linked = seeded_client.post(f"/api/orders/{order_id}/customer-roles", json={"customer_id": customer.id, "role": role}, headers=headers)
    assert linked.status_code == 200, linked.text
    listed = seeded_client.get(f"/api/orders/{order_id}/ledger-row", headers=headers)
    assert listed.status_code == 200, listed.text
    assert any(item["role"] == role and item["name"] == "补关联客户" for item in listed.json()["customers"])


@pytest.mark.parametrize(
    ("order_type", "key", "label", "kind", "value"),
    [
        ("HS", "bound_phone_owner", "手机号绑定人", "TEXT", "张三"),
        *[(code, "business_responsible_ids", "业务操作人", "MULTI_SELECT", [1]) for code in ("HS", "TH", "DG")],
    ],
)
def test_order_extra_follows_config_and_can_be_filled_later(seeded_client, seeded_db, headers, order_type, key, label, kind, value):
    field = OrderFormField(order_type_code=order_type, field_key=key, label=label, field_type=kind, required=True,
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    payload = {"order_type": order_type, "trade_date": D.isoformat()}
    if key != "business_responsible_ids":
        payload["form_extra"] = {"business_responsible_ids": [1]}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    field.is_active = False
    seeded_db.commit()
    created = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    if key == "business_responsible_ids":
        assert created.status_code == 422, created.text
        return
    assert created.status_code == 201, created.text
    order_id = created.json()["id"]
    saved = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [], "orders": [{"order_id": order_id, "expected": {"form_extra": {key: None}}, "form_extra": {key: value}}]})
    assert saved.status_code == 200, saved.text
    seeded_db.expire_all()
    assert seeded_db.get(Order, order_id).form_extra[key] == value


def test_order_responsible_condition_uses_account_data(seeded_client, seeded_db, headers):
    seeded_db.add(OrderFormField(order_type_code="HS", field_key="business_responsible_ids", label="业务操作人", field_type="MULTI_SELECT", required=False,
        required_when={"field": "game_type", "op": "filled"}, is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    payload = {"order_type": "HS", "trade_date": D.isoformat(), "account_snapshot": {"game_type": "测试游戏"}}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    payload["form_extra"] = {"business_responsible_ids": [1]}
    saved = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 201, saved.text
    order_id = saved.json()["id"]
    cleared = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [], "orders": [{"order_id": order_id, "expected": {"form_extra": {"business_responsible_ids": [1]}}, "form_extra": {"business_responsible_ids": []}}]})
    assert cleared.status_code == 422, cleared.text
    cleared_with_game = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [], "profile": {"game_type": None}, "expected_profile": {"game_type": "测试游戏"}, "orders": [{"order_id": order_id, "expected": {"form_extra": {"business_responsible_ids": [1]}}, "form_extra": {"business_responsible_ids": []}}]})
    assert cleared_with_game.status_code == 422, cleared_with_game.text


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
@pytest.mark.parametrize("field_key", ["game_type", "channel_region", "game_password"])
def test_order_inventory_profile_follows_config_and_can_be_filled_later(seeded_client, seeded_db, headers, order_type, field_key):
    from app.settings.field_definitions.games.game_types import create_game_type
    label, field_type, value = "账号密码", "TEXT", "补录密码"
    snapshot = {}
    if field_key != "game_password":
        label, field_type = "游戏资料", "SELECT"
        game = create_game_type(seeded_db, name="测试游戏类型", channel_regions=[{"label": "测试区服"}], actor="pytest")
        if field_key == "channel_region":
            snapshot = {"game_type": game.value}
        value = game.value if field_key == "game_type" else game.channel_regions[0]["value"]
    field = OrderFormField(order_type_code=order_type, field_key=field_key, label=label, field_type=field_type, required=True,
        is_active=True, is_custom=False, locked=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(field)
    seeded_db.commit()
    payload = {"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]}}
    if field_key != "game_password":
        payload["account_snapshot"] = snapshot
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    field.is_active = False
    seeded_db.commit()
    created = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert created.status_code == 201, created.text
    saved = seeded_client.patch(f"/api/orders/{created.json()['id']}/execution-edit", headers=headers, json={"events": [], "profile": {field_key: value}, "expected_profile": {field_key: None}})
    assert saved.status_code == 200, saved.text
    assert getattr(seeded_db.get(Account, created.json()["account_id"]), field_key) == value


@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_optional_game_account_creates_inventory_and_required_rejects_empty(seeded_client, seeded_db, headers, order_type):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    row = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == order_type, OrderFormField.field_key == "game_account"))
    row.is_active = True
    row.required = False
    responsible = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == order_type, OrderFormField.field_key == "business_responsible_ids"))
    responsible.required = False
    password = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == order_type, OrderFormField.field_key == "game_password"))
    if password is not None:
        password.required = False
    for key in ("game_type", "channel_region"):
        reference = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == order_type, OrderFormField.field_key == key))
        if reference is not None:
            reference.required = False
    customer = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == order_type, OrderFormField.field_key == "customer_id"))
    if customer is not None:
        customer.required = False
    supplier = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == order_type, OrderFormField.field_key == "supplier_nickname"))
    if supplier is not None:
        supplier.required = False
    seeded_db.commit()
    payload = {"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]}, "account_snapshot": {"game_type": "测试游戏"}}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    account = seeded_db.get(Account, response.json()["account_id"])
    assert account is not None and account.game_account is None and account.stock_no
    payload.pop("account_snapshot")
    without_snapshot = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert without_snapshot.status_code == 201, without_snapshot.text
    assert seeded_db.get(Account, without_snapshot.json()["account_id"]) is not None
    row.required = True
    seeded_db.commit()
    for extra in ({}, {"account_snapshot": {"game_type": "测试游戏"}}):
        rejected = seeded_client.post(
            "/api/orders", json={**payload, **extra}, headers={**headers, "Idempotency-Key": uuid4().hex},
        )
        assert rejected.status_code == 422, rejected.text
        assert "游戏账号" in rejected.text


def test_initial_cost_rejects_buy_only_portion(seeded_client, seeded_db, headers):
    response = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
        "order_type": "HS", "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
        "account_snapshot": {"game_account": "cost-portion-invalid"},
        "initial_buy": {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()},
        "initial_costs": [{"pool_id": 1, "amount": "10", "occurred_on": D.isoformat(), "portion": "PROFIT"}],
    })
    assert response.status_code == 422
    assert seeded_db.scalar(select(Account.id).where(Account.game_account == "cost-portion-invalid")) is None


@pytest.mark.parametrize("field", ["initial_buy", "initial_costs"])
@pytest.mark.parametrize("invalid_pool", [0, True, 2147483648])
def test_initial_payment_rejects_invalid_pool_without_creating_order(seeded_client, seeded_db, headers, field, invalid_pool):
    payload = {
        "order_type": "HS", "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
        "account_snapshot": {"game_account": f"invalid-pool-{field}"},
        "initial_buy": {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()},
        "initial_costs": [{"pool_id": 1, "amount": "10", "occurred_on": D.isoformat()}],
    }
    (payload[field][0] if field == "initial_costs" else payload[field])["pool_id"] = invalid_pool
    response = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert response.status_code == 422
    assert "pool_id" in response.text
    assert seeded_db.scalar(select(Account.id).where(Account.game_account == f"invalid-pool-{field}")) is None


@pytest.mark.parametrize("invalid_pool", [0, True, 2147483648])
def test_order_event_rejects_invalid_pool_without_creating_cashflow(seeded_client, seeded_db, headers, invalid_pool):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=D, actor="pytest", account_snapshot={"game_account": "invalid-event-pool"})
    seeded_db.commit()
    response = seeded_client.post(f"/api/orders/{order.id}/events", headers={**headers, "Idempotency-Key": "invalid-pool-test"}, json={
        "event_type": "BUY", "occurred_on": D.isoformat(), "amount": "100", "pool_id": invalid_pool,
    })
    assert response.status_code == 422
    assert "pool_id" in response.text
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id)) is None
    assert seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == order.id)) is None
    with pytest.raises(Validation, match="pool_id"):
        post_event(seeded_db, order.id, event_type="BUY", occurred_on=D, amount="100", pool_id=invalid_pool, actor="pytest")


def test_order_create_validates_active_custom_field_values(seeded_db):
    field = OrderFormField(
        order_type_code="HS",
        field_key="idcard_check",
        label="身份证",
        field_type="NUMBER",
        required=True,
        is_active=True,
        is_custom=True,
        section="ACCOUNT_PRODUCT",
        sort_order=1000,
    )
    seeded_db.add(field)
    seeded_db.flush()

    with pytest.raises(Validation, match="必须为数字"):
        create_order(
            seeded_db,
            order_type="HS",
            trade_date=D,
            actor="pytest",
            account_snapshot={"game_account": "invalid-extra-account"},
            form_extra={"business_responsible_ids": [1], "idcard_check": "not-a-number"},
        )

def test_account_product_custom_values_follow_inline_inventory_account(seeded_db):
    field = OrderFormField(
        order_type_code="HS",
        field_key="idcard_store",
        label="身份证",
        field_type="TEXT",
        required=False,
        is_active=True,
        is_custom=True,
        section="ACCOUNT_PRODUCT",
        sort_order=1001,
    )
    seeded_db.add(field)
    seeded_db.flush()

    order = create_order(
        seeded_db,
        order_type="HS",
        trade_date=D,
        actor="pytest",
        account_snapshot={
            "game_account": "account-extra-store",
            "extra_values": {"idcard_store": "123456"},
        },
        form_extra={"business_responsible_ids": [1], "idcard_store": "123456"},
    )

    account = seeded_db.get(Account, order.account_id)
    assert account is not None
    assert account.form_extra == {"idcard_store": "123456"}
    assert order.form_extra == {"business_responsible_ids": [1]}

@pytest.mark.parametrize(("order_type", "inventory_type"), [("HS", "RECOVERY"), ("TH", "PICKUP"), ("DG", "CONSIGNMENT")])
def test_inline_order_creates_inventory_in_one_request(seeded_client, seeded_db, headers, order_type, inventory_type):
    payload = {
        "order_type": order_type, "trade_date": D.isoformat(),
        "account_snapshot": {"game_account": f"inline-api-{order_type}"},
        "form_extra": {"business_responsible_ids": [2]},
    }
    if order_type != "DG":
        payload["initial_buy"] = {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()}
        payload["initial_costs"] = [{"pool_id": 1, "amount": "10", "occurred_on": D.isoformat(), "flow_category": "FEE"}]
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    account = seeded_db.get(Account, response.json()["account_id"])
    assert account is not None
    assert account.inventory_type == inventory_type
    assert account.cost_amount == Decimal("110.00" if order_type != "DG" else "0.00")

    from app.business.profit_allocation.candidates import allocation_candidates
    order = seeded_db.get(Order, response.json()["id"])
    assert allocation_candidates(seeded_db, order)["BUY"] == [2]
    buy = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "BUY"))
    if order_type == "DG":
        assert buy is None
    else:
        flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id, Cashflow.source_id == buy.event_no))
        assert buy.operator_user_ids == flow.operator_user_ids == [2]
    if order_type != "DG":
        order_id = response.json()["id"]
        assert not seeded_db.scalars(
            select(OrderEvent).where(
                OrderEvent.order_id == order_id,
                OrderEvent.event_type == "COST",
            )
        ).first()
        expense = seeded_db.scalars(
            select(Cashflow).where(
                Cashflow.order_id == order_id,
                Cashflow.category == "FEE",
            )
        ).first()
        assert expense is not None
        assert expense.direction == "OUT"
        assert expense.accounting_attribute == {
            "HS": "SELF_DIRECT_COST", "TH": "TH_DIRECT_COST",
        }[order_type]
        list_row = order_list_payload(seeded_db, [seeded_db.get(Order, order_id)])[0]
        assert list_row["cost_amount"] == Decimal("110.00")


def test_initial_costs_use_explicit_pools_without_default_lookup(seeded_client, seeded_db, headers):
    from sqlalchemy import event
    from app.domain.foundation import Pool

    default = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    other = seeded_db.scalar(select(Pool).where(Pool.id != default.id))
    reads = []

    def count_default_reads(conn, cursor, statement, parameters, context, executemany):
        if "FROM pools" in statement and "WHERE pools.status =" in statement:
            reads.append(statement)

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", count_default_reads)
    try:
        response = seeded_client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_type": "HS", "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
            "account_snapshot": {"game_account": "cost-default-snapshot"},
            "initial_buy": {"amount": "100", "occurred_on": D.isoformat(), "pool_id": default.id},
            "initial_costs": [
                {"pool_id": default.id, "amount": "1", "occurred_on": D.isoformat()},
                {"amount": "2", "occurred_on": D.isoformat(), "pool_id": other.id},
                {"pool_id": default.id, "amount": "3", "occurred_on": D.isoformat()},
            ],
        })
    finally:
        event.remove(connection, "before_cursor_execute", count_default_reads)
    assert response.status_code == 201, response.text
    flows = list(seeded_db.scalars(select(Cashflow).where(
        Cashflow.order_id == response.json()["id"], Cashflow.source_type == "ORDER",
    ).order_by(Cashflow.id)))
    assert [(flow.amount, flow.pool_id) for flow in flows] == [
        (Decimal("1"), default.id), (Decimal("2"), other.id), (Decimal("3"), default.id),
    ]
    assert seeded_db.get(Account, response.json()["account_id"]).cost_amount == Decimal("106")
    assert not reads


def test_order_success_time_is_inventory_entry_time(seeded_db):
    account = create_account(
        seeded_db,
        game_account="inventory-entry-from-order",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    account.inventory_entry_at = datetime(2026, 1, 1, 8, 0)
    seeded_db.flush()

    order = create_order(
        seeded_db,
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
        trade_date=D,
        actor="pytest",
        account_id=account.id,
    )

    assert account.inventory_entry_at == order.created_at.replace(microsecond=0)


def test_backdated_consignment_sale_uses_same_event_in_ledger_and_detail(seeded_client, seeded_db, headers):
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=D, actor="pytest",
                         account_snapshot={"game_account": "historical-backdated-sales"})
    # DG 属回库再售类，按「最后登记」取售出事件；补录的较新日期必须最后登记。
    for index, day in enumerate([5, 6]):
        ts = datetime(2026, 12, day, 16, 31)
        seeded_db.add(OrderEvent(order_id=order.id, event_no=f"{order.order_no}-S{index}", event_type="SELL",
                                 amount="10", occurred_on=ts.date(), posted_at=ts, is_posted=True,
                                 created_by="pytest", updated_by="pytest"))
        seeded_db.flush()
    seeded_db.commit()
    listed = seeded_client.get(f"/api/orders/{order.id}/ledger-row", headers=headers).json()
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    current_id = detail["orders"][0]["latest_sale_event_id"]
    current_row = next(row for row in detail["detail_view"]["execution_rows"] if row["event_id"] == current_id)
    assert listed["sale_at"] == current_row["occurred_at"] == detail["detail_view"]["lifecycle"]["sold_at"] == "2026-12-06T16:31:00"


def test_order_list_payload_includes_inventory_and_sale_responsibility_timestamps(seeded_db, seeded_client, headers):
    order = _order(seeded_db)
    account = seeded_db.get(Account, order.account_id)
    assert account is not None
    account.inventory_entry_at = datetime(2026, 10, 1, 9, 30, 0)
    account.created_by = "inventory-user"
    seeded_db.flush()

    post_event(
        seeded_db,
        order.id,
        event_type="BUY",
        amount="100.00",
        occurred_on=D,
        actor="inventory-user",
        pool_id=1,
    )
    sale, _ = post_event(
        seeded_db,
        order.id,
        event_type="SELL",
        amount="150.00",
        occurred_on=D,
        actor="sale-user",
        pool_id=2,
    )
    sale.posted_at = datetime(2026, 10, 4, 16, 31)
    sale.created_at = datetime(2026, 10, 17, 16, 45, 0)
    seeded_db.flush()

    row = order_list_payload(seeded_db, [order])[0]

    assert row["inventory_entry_at"] == datetime(2026, 10, 1, 9, 30, 0)
    assert row["inventory_operator"] == "种子用户1"
    # 售卖时间取卖出事件的业务发生日 D，与 created_at 无关（created_at 是写入时刻）。
    assert row["sale_at"] == datetime(2026, 10, 4, 16, 31)
    seeded_db.commit()
    changed_time = "2026-12-06T17:42:00"
    saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": sale.id, "amount": "150.00", "expected_amount": "150.00", "occurred_at": changed_time,
        "expected": {"occurred_at": "2026-10-04T16:31:00"},
    }]})
    assert saved.status_code == 200, saved.text
    listed = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers).json()["items"][0]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()["detail_view"]
    assert listed["sale_at"] == detail["lifecycle"]["sold_at"] == changed_time
    assert next(entry["occurred_at"] for entry in detail["execution_rows"] if entry["event_id"] == sale.id) == changed_time
    assert row["sale_operator"] is None

    from app.domain.users import User
    employee = seeded_db.scalar(select(User).where(User.is_active.is_(True)).order_by(User.id))
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [employee.id]}
    seeded_db.flush()
    row = order_list_payload(seeded_db, [order])[0]
    assert row["business_operator"] == (employee.display_name or employee.username)
    assert row["inventory_operator"] == row["business_operator"]

    # 运营操作人 = 交付操作人（无 OPERATE 事件、无覆盖回写时）；operation_responsible_ids 覆盖优先。
    order.form_extra = {**(order.form_extra or {}), "delivery_responsible_ids": [employee.id]}
    seeded_db.flush()
    row = order_list_payload(seeded_db, [order])[0]
    assert row["operation_operator"] == (employee.display_name or employee.username)

    operator = seeded_db.scalars(select(User).where(
        User.is_active.is_(True), User.id != employee.id,
    ).order_by(User.id)).first()
    assert operator is not None
    order.form_extra = {**(order.form_extra or {}), "operation_responsible_ids": [operator.id]}
    seeded_db.flush()
    row = order_list_payload(seeded_db, [order])[0]
    assert row["operation_operator"] == (operator.display_name or operator.username)
    assert row["inventory_operator"] == (employee.display_name or employee.username)

def test_failed_initial_cost_rolls_back_order_and_inventory(app, seeded_db, v1_engine, headers, monkeypatch):
    from fastapi.testclient import TestClient
    from sqlalchemy.orm import sessionmaker
    from app.core import database

    monkeypatch.setattr(database, "get_session_factory", lambda: sessionmaker(bind=v1_engine))
    with TestClient(app) as client:
        response = client.post("/api/orders", headers={**headers, "Idempotency-Key": uuid4().hex}, json={
            "order_type": "HS", "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]},
            "account_snapshot": {"game_account": "rollback-inline"},
            "initial_buy": {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()},
            "initial_costs": [{"pool_id": 1, "amount": "0", "occurred_on": D.isoformat()}],
        })
    assert response.status_code == 422, response.text
    assert seeded_db.scalar(select(Account).where(Account.game_account == "rollback-inline")) is None
    assert seeded_db.scalar(
        select(Order).where(
            # 跨方言 JSON 取值：func.json_extract 是 SQLite 专有函数，PG 无此函数。
            Order.account_snapshot["game_account"].as_string() == "rollback-inline"
        )
    ) is None


def test_database_accepts_th_order_snapshot_and_rejects_custom_type(seeded_db):
    """2026-10-28 口径：快照 CHECK 放宽为回收、提号和代挂通用，自定义类型仍被库层拒绝。"""
    order = _order(seeded_db, order_type="TH")
    order.account_snapshot = {"game_account": "th-text-only"}
    seeded_db.flush()
    seeded_db.refresh(order)
    assert order.account_snapshot == {"game_account": "th-text-only"}
    seeded_db.rollback()

    custom = Order(order_no=f"XX{uuid4().hex[:8]}", order_type="XX", trade_date=D, created_by="pytest", updated_by="pytest")
    custom.account_snapshot = {"game_account": "custom-text"}
    seeded_db.add(custom)
    with pytest.raises(IntegrityError) as exc:
        seeded_db.flush()
    assert exc.value.orig.diag.constraint_name == "ck_orders_order_account_snapshot_type_valid"
    seeded_db.rollback()

@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_sell_completes_non_installment_orders(seeded_db, order_type):
    inventory_context = {
        "HS": ("SELF", "RECOVERY"),
        "TH": ("DISTRIBUTION", "PICKUP"),
        "DG": ("DISTRIBUTION", "CONSIGNMENT"),
    }[order_type]
    account = create_account(
        seeded_db,
        game_account=f"sell-completes-{order_type.lower()}-{uuid4().hex[:10]}",
        business_mode=inventory_context[0],
        inventory_type=inventory_context[1],
        actor="pytest",
    )
    order = _order(seeded_db, order_type=order_type, account_id=account.id)

    if order_type in {"HS", "TH"}:
        post_event(
            seeded_db,
            order.id,
            event_type="BUY",
            amount=Decimal("100"),
            occurred_on=D,
            actor="pytest",
            pool_id=1,
        )

    post_event(
        seeded_db,
        order.id,
        event_type="SELL",
        amount=Decimal("150"),
        occurred_on=D,
        actor="pytest",
        pool_id=2,
    )

    assert order.status == OrderStatus.COMPLETED.value


@pytest.mark.parametrize("order_type", ["HS", "TH"])
def test_purchase_payment_proof_links_only_buy_flow(seeded_client, seeded_db, headers, order_type, tmp_path, monkeypatch):
    """回收和提号的支付凭证只关联初始买入流水，独立于订单和附加支出。"""
    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    image = BytesIO()
    Image.new("RGB", (2, 2)).save(image, "PNG")
    encoded = "data:image/png;base64," + base64.b64encode(image.getvalue()).decode()
    buy = {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()}
    payload = {"order_type": order_type, "trade_date": D.isoformat(), "form_extra": {"business_responsible_ids": [1]}, "initial_buy": buy,
               "account_snapshot": {"game_account": f"payment-{order_type}"}}

    def submit(**extra):
        return seeded_client.post("/api/orders", json={**payload, **extra},
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    assert submit(proof_images=[encoded]).status_code == 422
    field = seeded_client.post("/api/order-form-fields", headers=headers, json={
        "order_type_code": order_type, "field_key": "proof_images", "label": "支付凭证",
        "required": True, "section": "FINANCE",
    })
    assert field.status_code in (200, 201) and not field.json()["is_custom"], field.text
    missing = submit(form_extra={"proof_images": "fake"})
    assert missing.status_code == 422 and "支付凭证" in missing.text
    assert submit(initial_buy=None, proof_images=[encoded]).status_code == 422
    failed = seeded_db.begin_nested()
    assert submit(proof_images=[encoded, "ZmFrZQ=="]).status_code == 422
    failed.rollback()
    assert not list(tmp_path.iterdir())
    created = submit(proof_images=[encoded], initial_costs=[{**buy, "amount": "10"}])
    assert created.status_code == 201, created.text
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.order_id == created.json()["id"])).all()
    assert len(flows) == 2

    def files(kind, number):
        return seeded_client.get("/api/attachments", headers=headers, params={
            "entity_type": kind, "entity_id": number,
        }).json()["items"]

    assert not files("order", created.json()["order_no"])
    for flow in flows:
        attachments = files("cashflow", flow.flow_no)
        if flow.category == "BUY":
            assert [item["file_name"] for item in attachments] == ["支付凭证-1.png"]
            assert seeded_client.get(f"/api/attachments/{attachments[0]['id']}/download", headers=headers).content == image.getvalue()
        else:
            assert not attachments
