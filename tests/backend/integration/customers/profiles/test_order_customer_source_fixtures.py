"""PARTY-01 R9 fixture：客户来源「可输入选填」+ 四类建单「落库级断言」。

背景（2026-10-28）：客户来源字段由「严格 SELECT + 独立 _other 文本分支」改为
「可自由输入的 SELECT（combobox）+ 选填」。后端 create_order 对 form_extra 原样落库
（service.py:432）、不校验选项/必填，所以「可输入」与「选填」都是 API 既有的契约行为；
本文件用针对性 fixture 把它们锁死，避免日后回归。

落库级断言：三类建单（HS/TH/DG）经 API 创建后，直接查库确认 Order 行与
（DG/HS/TH 各自触发的）库存 Account 行确实落地，而非只看响应回显。
"""
from __future__ import annotations

from uuid import uuid4

import pytest
from datetime import date

from sqlalchemy import select

from app.domain.parties import Counterparty, Customer
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.customers.profiles.customer_ops.writes import create_customer
from app.customers.counterparty.counterparties import create_counterparty

D = date(2026, 10, 4)

# 各业务类型对应的客户来源字段键（与 order_form_fields 种子一致）。
CUSTOMER_SOURCE_KEY = {
    "HS": "customer_source",
    "TH": "customer_source",
    "DG": "dg_customer_source",
}

def _base_payload(order_type: str) -> dict:
    """返回该类型「最小可建单」负载（含触发内联库存账号的必填项）。"""
    base = {"form_extra": {"business_responsible_ids": [1]}, "order_type": order_type, "trade_date": D.isoformat()}
    if order_type == "HS":
        return {
            **base,
            "account_snapshot": {"game_account": "r9-hs-account"},
            "initial_buy": {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()},
            "initial_costs": [{"pool_id": 1, "amount": "10", "occurred_on": D.isoformat(), "flow_category": "FEE"}],
        }
    if order_type == "TH":
        return {
            **base,
            "account_snapshot": {"game_account": "r9-th-account"},
            "initial_buy": {"pool_id": 1, "amount": "100", "occurred_on": D.isoformat()},
            "initial_costs": [{"pool_id": 1, "amount": "10", "occurred_on": D.isoformat(), "flow_category": "FEE"}],
        }
    if order_type == "DG":
        return {**base, "account_snapshot": {"game_account": "r9-dg-account"}}

# ------------------------------------------------------------------ 客户来源：可输入选填
@pytest.mark.parametrize("free_value", ["抖音直播间引流", ""])
@pytest.mark.parametrize("order_type", ["HS", "TH", "DG"])
def test_customer_source_accepts_free_typed_value(seeded_client, seeded_db, headers, order_type, free_value):
    """可输入：不在预设选项里的自由文本也应被接受并落库。"""
    key = CUSTOMER_SOURCE_KEY[order_type]
    payload = _base_payload(order_type)
    payload["form_extra"] = {"business_responsible_ids": [1], key: free_value}

    resp = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert resp.status_code == 201, resp.text

    order = seeded_db.get(Order, resp.json()["id"])
    assert order is not None
    if free_value:
        assert order.form_extra is not None
        assert order.form_extra.get(key) == free_value


def test_disabled_customer_source_cannot_be_used_for_new_customer(seeded_client, seeded_db, headers):
    from app.domain.options import OptionSet
    source = OptionSet(code="CUSTOMER_SOURCE", label="客户来源", group="BUSINESS", editable=True,
                       options=[{"value": "source_disabled", "label": "停用来源", "disabled": True}],
                       created_by="pytest", updated_by="pytest")
    seeded_db.add(source)
    seeded_db.flush()
    payload = _base_payload("DG")
    payload["customer_input"] = {"display_name": "客户", "role": "CONSIGNOR", "source": "source_disabled"}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code in (400, 422), response.text
    assert "客户来源已停用" in response.text


@pytest.mark.parametrize(("order_type", "kind", "role"), [("HS", "customer", "SELLER"), ("DG", "customer", "CONSIGNOR"), ("TH", "counterparty", "PEER")])
def test_order_inline_party_saves_profile_extra_fields(seeded_client, seeded_db, headers, order_type, kind, role):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field

    create_order_form_field(seeded_db, order_type_code="CUSTOMER" if kind == "customer" else "COUNTERPARTY",
                            field_key="region", label="地区", required=True, actor="pytest")
    payload = _base_payload(order_type)
    draft = {"display_name": f"建单{order_type}档案", "role": role, "source": "来源甲", "extra_values": {"region": "上海"}}
    if kind == "counterparty":
        draft["type"] = "PEER"
    payload[f"{kind}_input"] = draft
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    model = Customer if kind == "customer" else Counterparty
    party = seeded_db.scalar(select(model).where(model.display_name == draft["display_name"]))
    assert party is not None
    assert party.source == "来源甲"
    assert party.form_extra == {"region": "上海"}


def test_recovery_uses_exact_selected_customer_without_overwriting_profile(seeded_client, seeded_db, headers):
    from app.domain.parties import OrderCustomerRole

    first = create_customer(seeded_db, display_name="同名客户", phone="13800000000", actor="pytest")
    selected = create_customer(seeded_db, display_name="同名客户", phone="13900000000", actor="pytest")
    payload = _base_payload("HS")
    payload["customer_input"] = {
        "display_name": "同名客户", "role": "SELLER", "phone": "13700000000",
        "resolution": {"action": "USE", "record_id": selected.id},
    }
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    link = seeded_db.scalar(select(OrderCustomerRole).where(OrderCustomerRole.order_id == response.json()["id"]))
    assert link is not None and link.customer_id == selected.id and link.customer_id != first.id
    seeded_db.refresh(selected)
    assert selected.phone == "13900000000"


@pytest.mark.parametrize("kind", ["customer", "counterparty"])
@pytest.mark.parametrize("other_active", [False, True])
def test_order_disabled_name_needs_choice_before_creating_another_profile(
    seeded_client, seeded_db, headers, kind, other_active,
):
    """唯一同名或手机唯一命中已拉黑档案时，须先核对，另建后只关联新档。"""
    from app.core.database import get_db
    from app.customers.counterparty.counterparties import set_counterparty_status
    from app.customers.profiles.customer_ops.status import set_customer_status
    from app.domain.parties import OrderCustomerRole, OrderCounterpartyRole

    fields = {"display_name": "同名旧档", "phone": "13800000001"}
    if kind == "customer":
        old = create_customer(seeded_db, **fields, actor="pytest")
        set_customer_status(seeded_db, old.id, "DISABLED", actor="pytest")
        if other_active:
            create_customer(seeded_db, display_name=fields["display_name"], actor="pytest")
        model, link = Customer, OrderCustomerRole
        payload, draft = _base_payload("DG"), {**fields, "role": "CONSIGNOR"}
    else:
        old = create_counterparty(seeded_db, **fields, type="PEER", actor="pytest")
        set_counterparty_status(seeded_db, old.id, False, actor="pytest")
        if other_active:
            create_counterparty(seeded_db, display_name=fields["display_name"], type="PEER", actor="pytest")
        model, link = Counterparty, OrderCounterpartyRole
        payload, draft = _base_payload("TH"), {**fields, "type": "PEER", "role": "PEER"}
    payload[f"{kind}_input"] = draft
    seeded_db.commit()

    # 与正式接口一致，第一次返回核对提示时回滚事务，同一草稿继续使用原请求键。
    def request_transaction():
        with seeded_db.begin_nested():
            yield seeded_db

    seeded_client.app.dependency_overrides[get_db] = request_transaction
    key = {**headers, "Idempotency-Key": uuid4().hex}
    conflict = seeded_client.post("/api/orders", json=payload, headers=key)
    assert conflict.status_code == 409, conflict.text
    response = conflict.json()
    assert response["code"] == "PARTICIPANT_CHOICE_REQUIRED"
    assert response["details"]["kind"] == kind and response["details"]["allow_new"]
    assert any(c["id"] == old.id and c["status"] == "DISABLED" for c in response["details"]["candidates"])
    assert seeded_db.scalar(select(Order.id)) is None

    draft["resolution"] = {"action": "NEW"}
    saved = seeded_client.post("/api/orders", json=payload, headers=key)
    assert saved.status_code == 201, saved.text
    role = seeded_db.scalars(select(link).where(link.order_id == saved.json()["id"])).one()
    current = seeded_db.get(model, getattr(role, f"{kind}_id"))
    assert current.id != old.id and current.status == "ACTIVE" and current.phone == fields["phone"]
    seeded_db.refresh(old)
    assert old.status == "DISABLED"


def test_recovery_selected_customer_supplies_profile_fields_for_required_order_validation(seeded_client, seeded_db, headers):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="HS", field_key="source_detail", label="来源说明",
                                 field_type="TEXT", required_when={"field": "customer_source", "op": "eq", "values": ["来源甲"]}, is_active=True, is_custom=True,
                                 created_by="pytest", updated_by="pytest"))
    selected = create_customer(seeded_db, display_name="已有客户", source="来源甲", actor="pytest")
    payload = _base_payload("HS")
    payload["customer_input"] = {"display_name": "已有客户", "role": "SELLER",
                                 "resolution": {"action": "USE", "record_id": selected.id}}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    payload["form_extra"] = {"business_responsible_ids": [1], "source_detail": "转介绍"}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text


def test_pickup_selected_supplier_source_triggers_order_conditional_fields(seeded_client, seeded_db, headers):
    from app.domain.trade_models.form_config import OrderFormField

    seeded_db.add(OrderFormField(order_type_code="TH", field_key="source_detail", label="来源说明", field_type="TEXT",
                                 required_when={"field": "supplier_source", "op": "eq", "values": ["来源甲"]},
                                 is_active=True, is_custom=True, created_by="pytest", updated_by="pytest"))
    selected = create_counterparty(seeded_db, display_name="已有同行", type="PEER", source="来源甲", actor="pytest")
    payload = _base_payload("TH")
    payload["counterparty_input"] = {"display_name": "已有同行", "type": "PEER", "role": "PEER",
                                     "resolution": {"action": "USE", "record_id": selected.id}}
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422, missing.text
    payload["form_extra"] = {"business_responsible_ids": [1], "source_detail": "同行介绍"}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text


@pytest.mark.parametrize("existing", [False, True])
def test_pickup_accepts_custom_peer_type(seeded_client, seeded_db, headers, existing):
    from app.domain.parties import OrderCounterpartyRole
    from app.settings.field_definitions.catalog_seed import seed_catalog

    seed_catalog(seeded_db, actor="pytest")
    seeded_db.commit()
    created = seeded_client.post("/api/option-sets/COUNTERPARTY_TYPE/items", headers=headers,
                                 json={"label": "合作商"})
    assert created.status_code == 201, created.text
    type_code = next(item["value"] for item in created.json()["options"] if item["label"] == "合作商")
    assert type_code.startswith("counterparty_type_")
    payload = _base_payload("TH")
    payload["account_snapshot"].update({"game_type": "fixture-game", "channel_region": "fixture-channel", "game_password": "fixture-password"})
    payload["form_extra"] = {"business_responsible_ids": [1]}
    if existing:
        party = create_counterparty(seeded_db, display_name="合作商甲", type=type_code, source="合作商引荐", actor="pytest")
        seeded_db.commit()
        payload["counterparty_input"] = {"display_name": "合作商甲", "type": "PEER", "role": "PEER",
                                         "resolution": {"action": "USE", "record_id": party.id}}
    else:
        payload["counterparty_input"] = {"display_name": "合作商甲", "type": type_code, "role": "PEER", "source": "合作商引荐"}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    link = seeded_db.scalar(select(OrderCounterpartyRole).where(OrderCounterpartyRole.order_id == response.json()["id"]))
    assert link is not None and link.role == "PEER"
    assert seeded_db.get(Counterparty, link.counterparty_id).type == type_code


# ------------------------------------------------------------------ 三类建单：落库级断言
@pytest.mark.parametrize(
    ("order_type", "prefix", "inventory_type", "business_mode"),
    [
        ("HS", "HS", "RECOVERY", "SELF"),
        ("TH", "TH", "PICKUP", "DISTRIBUTION"),
        ("DG", "DG", "CONSIGNMENT", "DISTRIBUTION"),
    ],
)
def test_order_lands_with_inline_inventory_account(
    seeded_client, seeded_db, headers, order_type, prefix, inventory_type, business_mode
):
    """HS/TH/DG 建单（带 game_account）→ Order 行 + 内联库存 Account 行均落库。"""
    # 三种订单省略客户来源时，均应正常建单并落库。
    payload = _base_payload(order_type)
    assert CUSTOMER_SOURCE_KEY[order_type] not in payload.get("form_extra", {})
    resp = seeded_client.post(
        "/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex}
    )
    assert resp.status_code == 201, resp.text
    order_id = resp.json()["id"]

    order = seeded_db.get(Order, order_id)
    assert order is not None
    assert order.order_type == order_type
    assert order.status == "ACTIVE"
    assert order.order_no.startswith(prefix)
    assert order.account_id is not None

    account = seeded_db.get(Account, order.account_id)
    assert account is not None
    assert account.inventory_type == inventory_type
    assert account.business_mode == business_mode

def test_four_order_types_all_persist_distinct_rows(seeded_client, seeded_db, headers):
    """三类各建一单，库内同时存在 3 行、各自 order_no 前缀正确、互不复用编号。"""
    created = []
    for ot in ("HS", "TH", "DG"):
        resp = seeded_client.post(
            "/api/orders", json=_base_payload(ot), headers={**headers, "Idempotency-Key": uuid4().hex}
        )
        assert resp.status_code == 201, resp.text
        created.append((ot, resp.json()["order_no"]))

    prefixes = {ot: no for ot, no in created}
    assert prefixes["HS"].startswith("HS")
    assert prefixes["TH"].startswith("TH")
    assert prefixes["DG"].startswith("DG")
    # 编号互不相同
    assert len({no for _, no in created}) == 3

    db_rows = seeded_db.scalars(select(Order).where(Order.order_no.in_([no for _, no in created]))).all()
    assert len(db_rows) == 3


def test_order_inline_customer_updates_unique_matching_name(
    seeded_client, seeded_db, headers
):
    """唯一同名客户更新新手机号，未填写的联系方式保留。"""
    create_customer(
        seeded_db,
        display_name="同名客户",
        phone="13800000000",
        wechat="原微信",
        actor="pytest",
    )
    payload = _base_payload("HS")
    payload["customer_input"] = {
        "display_name": "同名客户",
        "role": "SELLER",
        "phone": "13900000000",
    }

    conflict = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert conflict.status_code == 409
    candidate, = conflict.json()["details"]["candidates"]
    assert "contacts" not in candidate
    stored = seeded_client.get(f"/api/customers/{candidate['id']}", headers=headers).json()
    assert stored["phone"] == "13800000000"
    payload["customer_input"]["resolution"] = {"action": "UPDATE", "record_id": candidate["id"],
                                                "expected_contacts": {k: stored[k] for k in ("contact_name", "phone", "wechat", "qq")}}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})

    assert response.status_code == 201, response.text
    customers = seeded_db.scalars(
        select(Customer).where(Customer.display_name == "同名客户").order_by(Customer.id)
    ).all()
    assert len(customers) == 1
    assert customers[0].phone == "13900000000"
    assert customers[0].wechat == "原微信"


def test_order_inline_supplier_updates_existing_contact(seeded_client, seeded_db, headers):
    supplier = create_counterparty(seeded_db, display_name="同行甲", type="PEER", phone="旧电话", wechat="原微信", actor="pytest")
    payload = _base_payload("TH")
    payload["counterparty_input"] = {"display_name": "同行甲", "type": "PEER", "role": "PEER", "phone": "新电话"}
    conflict = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert conflict.status_code == 409
    candidate, = conflict.json()["details"]["candidates"]
    stored = seeded_client.get(f"/api/counterparties/{candidate['id']}", headers=headers).json()
    payload["counterparty_input"]["resolution"] = {"action": "UPDATE", "record_id": supplier.id,
                                                    "expected_contacts": {k: stored[k] for k in ("contact_name", "phone", "wechat", "qq")}}
    supplier.wechat = "其他人刚更新的微信"
    seeded_db.flush()
    stale = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert stale.status_code == 409
    assert supplier.phone == "旧电话"
    payload["counterparty_input"]["resolution"]["expected_contacts"]["wechat"] = supplier.wechat
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    seeded_db.refresh(supplier)
    assert (supplier.phone, supplier.wechat) == ("新电话", "其他人刚更新的微信")
    assert len(seeded_db.scalars(select(Counterparty).where(Counterparty.display_name == "同行甲")).all()) == 1


def test_order_rejects_ambiguous_same_name_customer(seeded_client, seeded_db, headers):
    for phone in ("111", "222"):
        create_customer(seeded_db, display_name="重名客户", phone=phone, actor="pytest")
    payload = _base_payload("HS")
    payload["customer_input"] = {"display_name": "重名客户", "role": "SELLER", "phone": "333"}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 409
    assert len(response.json()["details"]["candidates"]) == 2
    assert sorted(c.phone for c in seeded_db.scalars(select(Customer).where(Customer.display_name == "重名客户")).all()) == ["111", "222"]


def test_order_failure_rolls_back_contact_update(seeded_client, seeded_db, headers, app):
    from app.core.database import get_db

    def request_transaction():
        with seeded_db.begin_nested():
            yield seeded_db

    app.dependency_overrides[get_db] = request_transaction
    customer = create_customer(seeded_db, display_name="回滚客户", phone="旧电话", actor="pytest")
    payload = _base_payload("HS")
    payload["customer_input"] = {"display_name": "回滚客户", "role": "SELLER", "phone": "新电话"}
    payload["customer_input"]["resolution"] = {"action": "UPDATE", "record_id": customer.id,
                                               "expected_contacts": {"phone": "旧电话"}}
    payload["order_type"] = "UNKNOWN"
    payload.pop("initial_buy")
    payload.pop("initial_costs")
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 422
    seeded_db.refresh(customer)
    assert customer.phone == "旧电话"


def test_supplier_update_requires_manage_permission(seeded_client, seeded_db):
    supplier = create_counterparty(seeded_db, display_name="受保护同行", type="PEER", phone="旧电话", actor="pytest")
    payload = _base_payload("TH")
    payload["counterparty_input"] = {"display_name": "受保护同行", "type": "PEER", "role": "PEER", "phone": "新电话"}
    payload["counterparty_input"]["resolution"] = {"action": "UPDATE", "record_id": supplier.id,
                                                    "expected_contacts": {"phone": "旧电话"}}
    response = seeded_client.post("/api/orders", json=payload, headers={"X-Dev-User": "operator", "Idempotency-Key": uuid4().hex})
    assert response.status_code == 403
    seeded_db.refresh(supplier)
    assert supplier.phone == "旧电话"


def test_order_rejects_snapshot_and_existing_account_together(seeded_client, headers):
    """建单的账号来源必须唯一，不能既引用库存又提交新账号快照。"""
    payload = _base_payload("HS")
    payload["account_id"] = 999999

    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})

    assert response.status_code == 422
    assert "账号快照与库存账号不能同时提交" in response.text


@pytest.mark.parametrize(("kind", "scope"), [("HS", "SELF"), ("DG", "TEAM")])
def test_order_inline_customer_inherits_operator_scope(seeded_client, seeded_db, kind, scope):
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    from app.domain.users import User
    employee = seeded_db.get(User, 9)
    employee.role, employee.owner_scope, employee.pool_ids = "OPERATOR", scope, [1]
    seeded_db.flush()
    user = CurrentUser.build(id=9, username=employee.username, roles=["OPERATOR"], owner_scope=scope, pool_ids={1})
    hidden = create_customer(seeded_db, display_name="新客", phone="其他人", owner_id=1, actor="pytest")
    payload = _base_payload(kind)
    payload["form_extra"] = {"business_responsible_ids": [user.id]}
    payload["customer_input"] = {"display_name": "新客", "role": "SELLER" if kind == "HS" else "CONSIGNOR"}
    response = seeded_client.post("/api/orders", json=payload, headers={"Authorization": f"Bearer {build_access_token(user)}", "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    assert seeded_db.scalar(select(Customer.owner_id).where(Customer.display_name == "新客", Customer.id != hidden.id)) == 9


def test_confirm_separate_customer_preserves_original(seeded_client, seeded_db, headers):
    original = create_customer(seeded_db, display_name="重名", phone="111", actor="pytest")
    payload = _base_payload("HS")
    payload["customer_input"] = {"display_name": "重名", "phone": "222", "role": "SELLER", "resolution": {"action": "NEW"}}
    response = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert response.status_code == 201, response.text
    seeded_db.refresh(original)
    assert original.phone == "111"
    assert sorted(seeded_db.scalars(select(Customer.phone).where(Customer.display_name == "重名"))) == ["111", "222"]


def test_order_create_retries_return_same_order_and_cashflows(seeded_client, seeded_db, headers):
    from app.core.database import get_db
    from app.domain.foundation import IdempotencyRecord
    from app.domain.trade_models.cashflow import Cashflow

    def request_transaction():
        with seeded_db.begin_nested():
            yield seeded_db
    seeded_client.app.dependency_overrides[get_db] = request_transaction
    payload = _base_payload("HS")
    missing_key = seeded_client.post("/api/orders", headers=headers, json=payload)
    assert missing_key.status_code == 422
    keyed = {**headers, "Idempotency-Key": "same-order-retry"}
    first = seeded_client.post("/api/orders", headers=keyed, json=payload)
    retry = seeded_client.post("/api/orders", headers=keyed, json=payload)
    assert first.status_code == retry.status_code == 201
    assert first.json() == retry.json()
    assert seeded_db.scalar(select(IdempotencyRecord.response).where(IdempotencyRecord.key == keyed["Idempotency-Key"])) == {"id": first.json()["id"]}
    changed = seeded_client.post("/api/orders", headers=keyed, json={**payload, "note": "不同业务"})
    assert changed.status_code == 409
    assert len(list(seeded_db.scalars(select(Cashflow.id).where(Cashflow.order_id == first.json()["id"])))) == 2


def test_initial_payment_pool_controls_required_receipt(seeded_client, seeded_db, headers):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    from app.domain.trade_models.form_config import OrderFormField
    if not seeded_db.scalar(select(OrderFormField.id).where(OrderFormField.order_type_code == "HS",
                                                           OrderFormField.field_key == "payment_pool_id")):
        seeded_db.add(OrderFormField(order_type_code="HS", field_key="payment_pool_id", label="资金账户",
                                     field_type="SELECT", is_custom=False, is_active=True, created_by="pytest", updated_by="pytest"))
        seeded_db.flush()
    create_order_form_field(seeded_db, order_type_code="HS", field_key="voucher", label="付款凭据", actor="pytest",
                            required_when={"field": "payment_pool_id", "op": "ne", "values": ["1"]})
    payload = _base_payload("HS")
    payload["initial_buy"]["pool_id"] = 2
    payload["form_extra"] = {"payment_pool_id": 1}
    required = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert required.status_code == 422 and "付款凭据" in required.text
    payload["form_extra"] = {"business_responsible_ids": [1]}
    del payload["initial_buy"]["pool_id"]
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "initial_buy.pool_id" in missing.text
    payload["initial_buy"]["pool_id"] = 1
    del payload["initial_costs"][0]["pool_id"]
    missing = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert missing.status_code == 422 and "initial_costs.0.pool_id" in missing.text
    payload["initial_costs"][0]["pool_id"] = 1
    saved = seeded_client.post("/api/orders", json=payload, headers={**headers, "Idempotency-Key": uuid4().hex})
    assert saved.status_code == 201, saved.text
