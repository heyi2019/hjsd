"""PARTY-01 CUS-02 客户需求池契约测试。"""
from __future__ import annotations

from datetime import date, datetime
import csv
import io
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from threading import Event
from uuid import uuid4

import pytest
from sqlalchemy import event, select

from app.business.orders.creation.create import create_order
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.order import Order
from app.customers.profiles.customer_ops.writes import create_customer
from app.customers.counterparty.counterparties import create_counterparty
from app.customers.leads.leads_lifecycle import close_lead, convert_lead
from app.customers.leads.leads_writes import create_lead
from app.core.errors import Conflict, NotFound, Validation
from app.customers.profiles.customer_merge import merge_customers
from app.customers.profiles.customer_ops.writes import set_customer_status, update_customer
from app.domain.foundation import AuditLog
from app.domain.parties import Customer, CustomerLead, OrderCustomerRole
from app.domain.users import CustomRole, User

pytestmark = pytest.mark.db


def _write_lead(client, headers, url, body):
    resource = url.removesuffix("/convert").removesuffix("/close")
    revision = client.get(resource, headers=headers).json()["revision"]
    send = client.patch if resource == url else client.post
    return send(url, headers=headers, json={"expected_revision": revision, **body})


def _lead_employee(db, *permissions, scope="ALL"):
    from app.core.security import CurrentUser, stored_grants
    from app.core.tokens import build_access_token

    role = CustomRole(code="CUSTOM_LEAD_DESK", name="需求岗位", permissions=stored_grants(permissions))
    employee = User(username="lead_desk", display_name="跟进员工", password_hash="unused",
                    role=role.code, owner_scope=scope)
    db.add_all([role, employee])
    db.commit()
    identity = CurrentUser(id=employee.id, username=employee.username, roles=(role.code,))
    return employee, {"Authorization": "Bearer " + build_access_token(identity)}


def _converted_lead(db, owner_id=None):
    customer = create_customer(db, display_name="原需求客户", actor="pytest")
    order = create_order(db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest",
                         customer_roles=[(customer.id, "BUYER")])
    lead = create_lead(db, customer_id=customer.id, request_type="FIND_ACCOUNT",
                       target="已转单", owner_id=owner_id, actor="pytest")
    convert_lead(db, lead.id, order_no=order.order_no, actor="pytest")
    db.commit()
    return lead, order


def _lead_order_fixture(db):
    from app.business.inventory.account_create import create_account

    account = create_account(db, game_account="lead-order-check", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    customer = create_customer(db, display_name="订单关联人", actor="pytest")
    order = create_order(db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest",
                         account_id=account.id, customer_roles=[(customer.id, "SELLER")])
    lead = create_lead(db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="跟进目标", actor="pytest")
    db.commit()
    return lead, order


def test_execution_edit_cannot_remove_last_customer_role_of_converted_lead(seeded_client, seeded_db, headers):
    lead, order = _lead_order_fixture(seeded_db)
    convert_lead(seeded_db, lead.id, order_no=order.order_no, actor="pytest")
    other = create_customer(seeded_db, display_name="改绑客户", actor="pytest")
    _, editor = _lead_employee(seeded_db, "order.read", "order.update", "order.link.customer", "customer.read")
    url = f"/api/orders/{order.id}/execution-edit"
    role = {"order_id": order.id, "entity_type": "customer", "entity_id": lead.customer_id, "role": "SELLER"}
    remove = {**role, "operation": "remove"}
    add = {**role, "operation": "add"}
    assert seeded_client.get(f"/api/leads/{lead.id}", headers=editor).status_code == 403
    conflict = seeded_client.patch(url, headers=editor, json={"events": [], "parties": [
        remove, {**add, "entity_id": other.id},
    ]})
    assert conflict.status_code == 409, conflict.text
    assert lead.lead_no not in conflict.text
    roles = select(OrderCustomerRole.customer_id, OrderCustomerRole.role).where(OrderCustomerRole.order_id == order.id)
    assert seeded_db.execute(roles).all() == [(lead.customer_id, "SELLER")]
    replaced = seeded_client.patch(url, headers=headers, json={"events": [], "parties": [remove, {**add, "role": "BUYER"}]})
    assert replaced.status_code == 200, replaced.text
    assert seeded_db.execute(roles).all() == [(lead.customer_id, "BUYER")]


def test_reconfirming_historical_cross_customer_pair_records_confirmation(seeded_client, seeded_db, headers):
    lead, order = _converted_lead(seeded_db)
    seeded_db.delete(seeded_db.scalar(select(OrderCustomerRole).where(OrderCustomerRole.order_id == order.id)))
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    association = {"order_no": order.order_no, "expected_order_id": order.id}
    assert _write_lead(seeded_client, headers, url, {"conversion": association}).status_code == 409
    association.update(confirmed_order_no=order.order_no, confirmed_customer_id=lead.customer_id)
    saved = _write_lead(seeded_client, headers, url, {"conversion": association})
    assert saved.status_code == 200 and saved.json()["converted_order_no"] == order.order_no
    audits = list(seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == lead.lead_no,
                       AuditLog.action == "LEAD_CONVERT").order_by(AuditLog.id)))
    assert len(audits) == 2 and audits[-1].after_json["cross_customer_confirmed"]
    assert audits[-1].after_json["customer_id"] == lead.customer_id


@pytest.mark.parametrize("mode", ["convert", "reassign", "options"])
def test_cancelled_orders_cannot_be_new_conversion_targets(seeded_client, seeded_db, headers, mode):
    lead, order = _lead_order_fixture(seeded_db)
    url = f"/api/leads/{lead.id}"
    existing = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 2), actor="pytest",
                            customer_roles=[(lead.customer_id, "SELLER")])
    historical = create_lead(seeded_db, customer_id=lead.customer_id, request_type="FIND_ACCOUNT", target="保留原单", actor="pytest")
    convert_lead(seeded_db, historical.id, order_no=order.order_no, actor="pytest")
    if mode == "reassign":
        convert_lead(seeded_db, lead.id, order_no=existing.order_no, actor="pytest")
    seeded_db.commit()
    cancelled = seeded_client.post(f"/api/orders/{order.id}/cancel", headers=headers, json={"reason": "撤回"})
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "CANCELLED"
    preserved = _write_lead(seeded_client, headers, f"/api/leads/{historical.id}", {"note": "取消后补充说明"})
    assert preserved.status_code == 200 and preserved.json()["converted_order_no"] == order.order_no
    assert preserved.json()["converted_order_cancelled"] is True
    if mode == "options":
        for keyword in ("", order.order_no):
            options = seeded_client.get(url + "/order-options", headers=headers, params={"keyword": keyword})
            assert options.status_code == 200 and order.order_no not in options.json()
        return
    if mode == "convert":
        result = _write_lead(seeded_client, headers, url + "/convert", {"order_no": order.order_no})
    else:
        result = _write_lead(seeded_client, headers, url, {"conversion": {
            "expected_order_id": existing.id, "order_no": order.order_no,
        }})
    assert result.status_code == 409, result.text
    original = seeded_client.get(url, headers=headers).json()
    assert original["converted_order_id"] == (existing.id if mode == "reassign" else None)


def test_changing_pending_order_requires_original_order_in_scope(seeded_client, seeded_db, headers):
    from app.core.security import stored_grants

    lead, original = _lead_order_fixture(seeded_db)
    employee, auth = _lead_employee(seeded_db, "lead.read", "lead.convert", "lead.close", "customer.read", "order.read", scope="SELF")
    lead.owner_id = employee.id
    lead.customer_id = None
    customer = create_customer(seeded_db, display_name="本人客户", actor="pytest", owner_id=employee.id)
    replacement = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 2), actor="pytest",
                               customer_roles=[(customer.id, "SELLER")], owner_id=employee.id)
    # 先合法建单再撤权，保留旧单归属并复核需求换绑的可见范围。
    seeded_db.get(CustomRole, employee.role).permissions = stored_grants(["lead.read", "lead.convert", "lead.close", "customer.read"])
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    pending = _write_lead(seeded_client, headers, url + "/convert", {"order_no": original.order_no})
    assert pending.status_code == 200 and pending.json()["pending_conversion"]
    current = seeded_client.get(url, headers=auth).json()
    assert current["converted_order_no"] is None and current["converted_order_id"] is None
    payload = {"expected_revision": current["revision"], "customer_id": customer.id, "order_no": replacement.order_no}
    denied = seeded_client.post(url + "/close", headers=auth, json={"reason": "结束", "expected_revision": current["revision"]})
    assert denied.status_code == 404
    hidden = seeded_client.post(url + "/convert", headers=auth, json=payload)
    assert hidden.status_code == 404 and original.order_no not in hidden.text
    unchanged = seeded_client.get(url, headers=headers).json()
    assert unchanged["customer_id"] is None and unchanged["converted_order_no"] == original.order_no
    accepted = seeded_client.post(url + "/convert", headers=headers, json=payload)
    assert accepted.status_code == 200 and accepted.json()["converted_order_no"] == replacement.order_no
    seeded_db.refresh(replacement)
    assert replacement.owner_id == employee.id


def test_lead_editor_without_conversion_permission_cannot_reassign_order(seeded_client, seeded_db):
    _, auth = _lead_employee(seeded_db, "customer.read", "lead.read", "lead.update")
    lead, order = _converted_lead(seeded_db)
    other = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 18), actor="pytest",
                         customer_roles=[(lead.customer_id, "BUYER")])
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    assert _write_lead(seeded_client, auth, url, {"note": "允许编辑"}).status_code == 200
    result = _write_lead(seeded_client, auth, url, {
        "note": "不得保存", "conversion": {"order_no": other.order_no, "expected_order_id": order.id},
    })
    assert result.status_code == 403, result.text
    seeded_db.refresh(lead)
    assert (lead.converted_order_id, lead.note) == (order.id, "允许编辑")


@pytest.mark.parametrize("action", ["create", "edit", "convert"])
def test_selecting_existing_lead_customer_requires_customer_read(seeded_client, seeded_db, action):
    _, auth = _lead_employee(seeded_db, "lead.read", "lead.create", "lead.update", "lead.convert")
    customer = create_customer(seeded_db, display_name="归属范围内客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest",
                         customer_roles=[(customer.id, "BUYER")])
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT",
                       target="待补客户", actor="pytest")
    lead.customer_id = None
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    if action == "create":
        result = seeded_client.post("/api/leads", headers=auth, json={
            "customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "客户引用",
        })
    elif action == "edit":
        result = _write_lead(seeded_client, auth, url, {"customer_id": customer.id})
    else:
        result = _write_lead(seeded_client, auth, url + "/convert", {"customer_id": customer.id, "order_no": order.order_no})
    assert result.status_code == 403, result.text
    seeded_db.refresh(lead)
    assert lead.customer_id is None and lead.status == "OPEN"


def test_changing_converted_customer_requires_order_review_and_audit(seeded_client, seeded_db, headers):
    lead, order = _converted_lead(seeded_db)
    original_id = lead.customer_id
    replacement = create_customer(seeded_db, display_name="更换客户", actor="pytest")
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    change = {"customer_id": replacement.id}
    assert _write_lead(seeded_client, headers, url, change).status_code == 409
    association = {"order_no": order.order_no, "expected_order_id": order.id}
    request = {**change, "conversion": association}
    challenge = _write_lead(seeded_client, headers, url, request)
    assert challenge.status_code == 409 and challenge.json()["details"]["customer_id"] == replacement.id
    seeded_db.refresh(lead)
    assert lead.customer_id == original_id
    association["confirmed_order_no"] = order.order_no
    assert _write_lead(seeded_client, headers, url, request).status_code == 409
    association["confirmed_customer_id"] = original_id
    assert _write_lead(seeded_client, headers, url, request).status_code == 409
    association["confirmed_customer_id"] = replacement.id
    updated = _write_lead(seeded_client, headers, url, request)
    assert updated.status_code == 200, updated.text
    assert (updated.json()["customer_id"], updated.json()["converted_order_no"]) == (replacement.id, order.order_no)
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "lead",
        AuditLog.entity_id == lead.lead_no, AuditLog.action == "LEAD_CONVERT").order_by(AuditLog.id.desc()))
    assert audit.before_json["customer_id"] == original_id
    assert audit.after_json["cross_customer_confirmed"] and audit.after_json["customer_id"] == replacement.id
    assert _write_lead(seeded_client, headers, url, {"customer_id": None, "conversion": association}).status_code == 422


def test_changing_converted_customer_with_inline_draft_confirms_the_same_draft(seeded_client, seeded_db, headers):
    lead, order = _converted_lead(seeded_db)
    url = f"/api/leads/{lead.id}"
    draft = {"display_name": "核对新建客户", "source": "INTRO"}
    association = {"order_no": order.order_no, "expected_order_id": order.id, "confirmed_order_no": order.order_no}
    payload = {"customer_input": draft, "conversion": association}
    assert _write_lead(seeded_client, headers, url, payload).status_code == 409
    association["confirmed_customer_input"] = {**draft, "display_name": "过期客户"}
    assert _write_lead(seeded_client, headers, url, payload).status_code == 409
    assert seeded_db.scalar(select(Customer.id).where(Customer.display_name == draft["display_name"])) is None
    association["confirmed_customer_input"] = draft
    saved = _write_lead(seeded_client, headers, url, payload)
    assert saved.status_code == 200, saved.text
    assert saved.json()["customer_display_name"] == draft["display_name"]
    assert saved.json()["converted_order_no"] == order.order_no


def test_inline_conversion_cannot_confirm_a_newly_matched_existing_customer(seeded_client, seeded_db, headers):
    lead, order = _converted_lead(seeded_db)
    url = f"/api/leads/{lead.id}"
    original = seeded_client.get(url, headers=headers).json()
    draft = {"display_name": "同名录入", "source": "INTRO"}
    association = {"order_no": order.order_no, "expected_order_id": order.id}
    payload = {"customer_input": draft, "conversion": association, "expected_revision": original["revision"]}
    challenge = _write_lead(seeded_client, headers, url, payload)
    assert challenge.status_code == 409 and challenge.json()["details"]["requires_confirmation"]
    other = create_customer(seeded_db, display_name=draft["display_name"], source="OTHER", actor="pytest")
    seeded_db.commit()
    association.update(confirmed_order_no=order.order_no, confirmed_customer_input=draft)
    stale = _write_lead(seeded_client, headers, url, payload)
    assert stale.status_code == 409, stale.text
    assert other.customer_no in stale.json()["message"]
    assert seeded_client.get(url, headers=headers).json()["customer_id"] == original["customer_id"]
    association.pop("confirmed_customer_input")
    association["confirmed_customer_id"] = other.id
    saved = _write_lead(seeded_client, headers, url, {"customer_id": other.id, "conversion": association})
    assert saved.status_code == 200 and saved.json()["customer_id"] == other.id


def test_lead_order_number_is_visible_only_in_order_scope(seeded_client, seeded_db, headers):
    employee, auth = _lead_employee(seeded_db, "lead.read", "lead.convert", scope="SELF")
    lead, order = _converted_lead(seeded_db, owner_id=employee.id)
    url = f"/api/leads/{lead.id}"
    for identity, expected in ((headers, order.order_no), (auth, None)):
        detail = seeded_client.get(url, headers=identity).json()
        listing = seeded_client.get("/api/leads/page", params={"customer_id": lead.customer_id}, headers=identity).json()
        assert detail["converted_order_id"] == listing["items"][0]["converted_order_id"] == (order.id if expected else None)
        assert detail["revision"] == listing["items"][0]["revision"]
        assert detail["converted_order_no"] == expected
        assert listing["items"][0]["converted_order_no"] == expected
        assert detail["converted_order_cancelled"] is (False if expected else None)
        assert listing["items"][0]["converted_order_cancelled"] is (False if expected else None)
    order.status = "CANCELLED"
    seeded_db.commit()
    assert seeded_client.get(url, headers=auth).json()["converted_order_cancelled"] is None
    order.owner_id = employee.id
    seeded_db.commit()
    assert seeded_client.get(url, headers=auth).json()["converted_order_no"] == order.order_no
    assert seeded_client.get(url, headers=auth).json()["converted_order_cancelled"] is True


def test_pending_conversion_with_optional_order_preserves_customer(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "LEADCONVERT", OrderFormField.field_key == "order_id"))
    field.required = False
    customer = create_customer(seeded_db, display_name="转单只补客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="补录", actor="pytest")
    lead.customer_id = None
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    response = _write_lead(seeded_client, headers, url + "/convert", {"customer_id": customer.id})
    assert response.status_code == 200, response.text
    saved = seeded_client.get(url, headers=headers).json()
    assert saved["customer_id"] == customer.id and saved["pending_conversion"]
    assert saved["status"] == "OPEN" and saved["converted_order_id"] is None
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "lead",
        AuditLog.entity_id == lead.lead_no, AuditLog.action == "LEAD_CONVERT"))
    assert audit.after_json["filled_customer_id"] == customer.id


@pytest.mark.parametrize("action", ["convert", "close"])
def test_lead_terminal_action_rechecks_revision_after_transfer(seeded_client, seeded_db, headers, action):
    customer = create_customer(seeded_db, display_name="转交前客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest",
                         customer_roles=[(customer.id, "BUYER")])
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="转交", actor="pytest")
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    revision = seeded_client.get(url, headers=headers).json()["revision"]
    latest = _write_lead(seeded_client, headers, url, {"target": "目标已变更"}).json()
    body = {"order_no": order.order_no} if action == "convert" else {"reason": "不再跟进"}
    stale = seeded_client.post(url + "/" + action, headers=headers, json={**body, "expected_revision": revision})
    assert stale.status_code == 409, stale.text
    current = seeded_client.post(url + "/" + action, headers=headers, json={**body, "expected_revision": latest["revision"]})
    assert current.status_code == 200, current.text


def test_lead_conversion_rejects_confirmation_for_different_customer(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="本次客户", actor="pytest")
    other = create_customer(seeded_db, display_name="上次客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="核对客户", actor="pytest")
    lead.customer_id = None
    seeded_db.commit()
    url = f"/api/leads/{lead.id}/convert"
    body = {"order_no": order.order_no, "confirmed_order_no": order.order_no, "customer_id": customer.id}
    assert _write_lead(seeded_client, headers, url, body).status_code == 409
    stale = _write_lead(seeded_client, headers, url, {**body, "confirmed_customer_id": other.id})
    assert stale.status_code == 409, stale.text
    assert stale.json()["details"]["customer_id"] == customer.id
    seeded_db.refresh(lead)
    assert lead.customer_id is None and lead.status == "OPEN"
    saved = _write_lead(seeded_client, headers, url, {**body, "confirmed_customer_id": customer.id})
    assert saved.status_code == 200 and saved.json()["customer_id"] == customer.id


@pytest.mark.parametrize("permissions,scope", [
    (["lead.read", "lead.update"], "SELF"),
    (["lead.read"], "ALL"),
    (["lead.update"], "ALL"),
])
def test_reject_lead_assignment_when_recipient_cannot_work_todo(seeded_client, seeded_db, headers, permissions, scope):
    employee, _ = _lead_employee(seeded_db, *permissions, scope=scope)
    customer = create_customer(seeded_db, display_name="分派客户", actor="pytest")
    seeded_db.commit()
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "分派"}
    assignment = {"followup_user_id": employee.id}
    created = seeded_client.post("/api/leads", headers=headers, json={**payload, **assignment})
    assert created.status_code == 422, created.text
    unassigned = seeded_client.post("/api/leads", headers=headers, json=payload).json()
    url = f"/api/leads/{unassigned['id']}"
    assert _write_lead(seeded_client, headers, url, assignment).status_code == 422
    assert seeded_client.get(url, headers=headers).json()["followup_user_id"] is None


def test_reassigning_lead_owner_cannot_break_an_open_todo(seeded_client, seeded_db, headers):
    employee, auth = _lead_employee(seeded_db, "lead.read", "lead.update", scope="SELF")
    customer = create_customer(seeded_db, display_name="本人范围客户", owner_id=employee.id, actor="pytest")
    seeded_db.commit()
    created = seeded_client.post("/api/leads", headers=headers, json={
        "customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "本人的需求",
        "followup_user_id": employee.id, "owner_id": employee.id,
    })
    assert created.status_code == 201, created.text
    url = f"/api/leads/{created.json()['id']}"
    assert _write_lead(seeded_client, headers, url, {"owner_id": None}).status_code == 422
    todos = seeded_client.get("/api/leads/page", headers=auth, params={"todo": "ALL"}).json()
    assert [row["id"] for row in todos["items"]] == [created.json()["id"]]
    employee.is_active = False
    seeded_db.commit()
    historical = _write_lead(seeded_client, headers, url, {"note": "补说明", "followup_user_id": employee.id})
    assert historical.status_code == 200, historical.text


def test_followup_scope_reduction_releases_only_inaccessible_open_todos(seeded_client, seeded_db, headers):
    employee, auth = _lead_employee(seeded_db, "lead.read", "lead.update")
    customer = create_customer(seeded_db, display_name="范围收窄客户", actor="pytest")
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "跟进",
               "next_followup_date": "2027-02-03", "followup_user_id": employee.id}
    outside = seeded_client.post("/api/leads", headers=headers, json=payload).json()
    own = seeded_client.post("/api/leads", headers=headers, json={**payload, "owner_id": employee.id}).json()
    closed = seeded_client.post("/api/leads", headers=headers, json=payload).json()
    assert _write_lead(seeded_client, headers, f"/api/leads/{closed['id']}/close", {"reason": "已结束"}).is_success
    assert seeded_client.get("/api/leads/page?todo=ALL", headers=auth).json()["total"] == 2
    changed = seeded_client.patch(f"/api/users/{employee.id}", headers=headers, json={"owner_scope": "SELF"})
    assert changed.status_code == 200, changed.text
    assert [row["id"] for row in seeded_client.get("/api/leads/page?todo=ALL", headers=auth).json()["items"]] == [own["id"]]
    returned = seeded_client.get("/api/leads/page?todo=UNASSIGNED", headers=headers).json()["items"]
    assert [(row["id"], row["owner_id"], row["next_followup_date"]) for row in returned] == [
        (outside["id"], None, "2027-02-03")]
    assert seeded_client.get(f"/api/leads/{closed['id']}", headers=headers).json()["followup_user_id"] == employee.id
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "lead", AuditLog.action == "LEAD_UPDATE",
                                                    AuditLog.entity_id == outside["lead_no"]))
    assert audit.before_json["followup_user_id"] == employee.id and audit.after_json["followup_user_id"] is None


@pytest.mark.parametrize("change", ["employee_role", "role_permissions", "role_status"])
def test_followup_release_on_loss_of_role_permissions(seeded_client, seeded_db, headers, change):
    employee, _ = _lead_employee(seeded_db, "lead.read", "lead.update")
    customer = create_customer(seeded_db, display_name="跟进岗位变动", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="待跟进",
                       owner_id=employee.id, followup_user_id=employee.id, actor="pytest")
    seeded_db.commit()
    if change == "employee_role":
        changed = seeded_client.patch(f"/api/users/{employee.id}", headers=headers, json={"role": "VIEWER"})
    elif change == "role_permissions":
        changed = seeded_client.put(f"/api/roles/{employee.role}", headers=headers,
                                    json={"name": "需求岗位", "permissions": ["lead.read"]})
    else:
        changed = seeded_client.patch(f"/api/roles/{employee.role}/status", headers=headers, json={"is_active": False})
    assert changed.status_code == 200, changed.text
    seeded_db.refresh(lead)
    assert lead.followup_user_id is None and lead.owner_id == employee.id and lead.status == "OPEN"


@pytest.mark.parametrize("change", ["leave_team", "disable_module", "owner_leaves"])
def test_followup_release_preserves_team_boundary_after_access_change(seeded_db, change):
    from app.domain.users import Team
    from app.settings.users.teams import update_team
    from app.settings.users.users import update_user
    from app.shared.team_scope import bind_team

    first = Team(code="first", name="一组", enabled_modules=["customers"])
    second = Team(code="second", name="二组", enabled_modules=["customers"])
    seeded_db.add_all([first, second])
    seeded_db.flush()
    employee, _ = _lead_employee(seeded_db, "lead.read", "lead.update", scope="TEAM")
    employee.team_ids = [first.id]
    owner = User(username="lead_owner", display_name="归属人", password_hash="unused", role="OPERATOR",
                 team_ids=[first.id])
    seeded_db.add(owner)
    seeded_db.flush()
    first_id, second_id, employee_id, owner_id = first.id, second.id, employee.id, owner.id
    bind_team(seeded_db, first_id)
    lead = CustomerLead(lead_no="REQ0001", owner_id=owner_id, followup_user_id=employee_id, target="旧工作室")
    seeded_db.add(lead)
    seeded_db.flush()
    lead_id = lead.id
    bind_team(seeded_db, second_id, organization=True)
    if change == "disable_module":
        update_team(seeded_db, first_id, changes={"enabled_modules": ["orders"]}, actor="pytest")
    else:
        user_id = employee_id if change == "leave_team" else owner_id
        update_user(seeded_db, user_id, changes={"team_ids": [second_id]}, actor="pytest")
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.action == "LEAD_UPDATE")) is None
    bind_team(seeded_db, first_id)
    saved = seeded_db.get(CustomerLead, lead_id)
    assert saved.followup_user_id is None and saved.owner_id == owner_id
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "LEAD_UPDATE", AuditLog.entity_id == "REQ0001"))
    assert audit.team_id == first_id and audit.before_json["followup_user_id"] == employee_id


def test_lead_assignment_respects_recipient_actual_team_and_modules(seeded_db):
    from app.customers.leads.leads_writes import update_lead
    from app.domain.users import Team
    from app.shared.team_scope import bind_team

    first = Team(code="lead_first", name="需求工作室一", enabled_modules=["customers"])
    second = Team(code="lead_second", name="需求工作室二", enabled_modules=["customers"])
    seeded_db.add_all([first, second])
    seeded_db.flush()
    employee, _ = _lead_employee(seeded_db, "lead.read", "lead.update")
    employee.team_ids = [first.id, second.id]
    seeded_db.commit()
    first_id, second_id, employee_id = first.id, second.id, employee.id

    def assign_in(team_id, *, organization=False):
        bind_team(seeded_db, team_id, organization=organization)
        customer = Customer(customer_no="CUS0001", display_name="同团队可分派")
        seeded_db.add(customer)
        seeded_db.flush()
        lead = CustomerLead(lead_no="REQ0001", customer_id=customer.id, request_type="FIND_ACCOUNT", target="核对团队")
        seeded_db.add(lead)
        seeded_db.flush()
        return update_lead(seeded_db, lead.id, followup_user_id=employee_id, actor="lead_desk")

    with pytest.raises(Validation):
        assign_in(second_id)
    seeded_db.rollback()
    assert assign_in(first_id).followup_user_id == employee_id
    seeded_db.rollback()
    bind_team(seeded_db, None)
    seeded_db.get(Team, second_id).enabled_modules = ["orders"]
    seeded_db.commit()
    with pytest.raises(Validation):
        assign_in(first_id)
    seeded_db.rollback()
    bind_team(seeded_db, None)
    seeded_db.get(Team, second_id).enabled_modules = ["customers"]
    seeded_db.get(User, employee_id).team_ids = [second_id]
    seeded_db.commit()
    with pytest.raises(Validation):
        assign_in(first_id, organization=True)


@pytest.mark.parametrize("action", ["claim", "assign"])
def test_lead_assignment_cannot_race_employee_deactivation(concurrent_customer_factory, action):
    from app.core.security import CurrentUser
    from app.customers.leads.leads_writes import claim_lead, update_lead

    factory = concurrent_customer_factory
    with factory() as db:
        customer = create_customer(db, display_name="人员停用", actor="pytest")
        lead_id = create_lead(db, customer_id=customer.id, request_type="FIND_ACCOUNT",
                              target="待分派", actor="pytest").id
        employee = User(username="leaving", display_name="待停用", password_hash="unused",
                        role="OPERATOR", owner_scope="ALL")
        db.add(employee)
        db.flush()
        user = CurrentUser.build(id=employee.id, username=employee.username, roles=["OPERATOR"], owner_scope="ALL")
        db.commit()
    with factory() as leaving, factory() as editing:
        leaving.get(User, user.id, with_for_update={"key_share": True}).is_active = False
        leaving.flush()
        editing.connection().exec_driver_sql("SET LOCAL statement_timeout = '3s'")
        with pytest.raises(Conflict):
            if action == "claim":
                claim_lead(editing, lead_id, user)
            else:
                update_lead(editing, lead_id, actor="pytest", followup_user_id=user.id)
        editing.rollback()
        leaving.commit()
        assert editing.get(CustomerLead, lead_id).followup_user_id is None


def test_claim_rechecks_employee_scope_after_authorization(seeded_db):
    from app.customers.leads.leads_writes import claim_lead
    from app.settings.auth.session import current_for_account
    from app.settings.users.users import update_user

    employee, _ = _lead_employee(seeded_db, "lead.read", "lead.update")
    previous = current_for_account(employee, seeded_db)
    customer = create_customer(seeded_db, display_name="认领时权限变更", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="待认领", actor="pytest")
    update_user(seeded_db, employee.id, changes={"owner_scope": "SELF"}, actor="pytest")
    with pytest.raises(Validation):
        claim_lead(seeded_db, lead.id, previous)
    seeded_db.refresh(lead)
    assert lead.followup_user_id is None


def test_converted_lead_can_change_system_order_with_confirmation_and_audit(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="转单客户", actor="pytest")
    original = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    other = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 18), actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="找号", actor="pytest")
    lead.status = "CONVERTED"
    lead.converted_order_id = original.id
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    payload = {"order_no": other.order_no, "expected_order_id": original.id}
    assert other.order_no in seeded_client.get(f"/api/leads/{lead.id}/order-options", params={"keyword": other.order_no}, headers=headers).json()
    missing = _write_lead(seeded_client, headers, url, {"conversion": {**payload, "order_no": "HS9999"}, "target": "不应保存"})
    assert missing.status_code == 404
    seeded_db.expire_all()
    assert seeded_db.get(CustomerLead, lead.id).target == "找号"
    conflict = _write_lead(seeded_client, headers, url, {"conversion": payload})
    assert conflict.status_code == 409 and conflict.json()["details"]["requires_confirmation"]
    updated = _write_lead(seeded_client, headers, url, {"conversion": {**payload, "confirmed_order_no": other.order_no}, "target": "已更新"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["status"] == "CONVERTED" and updated.json()["converted_order_id"] == other.id
    assert updated.json()["target"] == "已更新"
    assert _write_lead(seeded_client, headers, url, {"conversion": {**payload, "confirmed_order_no": other.order_no}}).status_code == 409
    audits = list(seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "lead", AuditLog.entity_id == lead.lead_no, AuditLog.action == "LEAD_CONVERT")))
    assert any(row.before_json and row.before_json.get("converted_order_id") == original.id and row.after_json.get("converted_order_id") == other.id for row in audits)


@pytest.mark.parametrize("status", ["CLOSED", "CONVERTED"])
def test_terminal_lead_can_edit_without_changing_status_or_order(seeded_client, seeded_db, headers, status):
    customer = create_customer(seeded_db, display_name="编辑需求客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="原目标", actor="pytest")
    lead.status = status
    lead.converted_order_id = order.id if status == "CONVERTED" else None
    seeded_db.commit()
    result = _write_lead(seeded_client, headers, f"/api/leads/{lead.id}", {"target": "新目标", "note": "补充说明"})
    assert result.status_code == 200, result.text
    assert result.json()["target"] == "新目标" and result.json()["note"] == "补充说明"
    assert result.json()["status"] == status and result.json()["converted_order_id"] == (order.id if status == "CONVERTED" else None)


def test_lead_creates_customer_atomically(seeded_client, seeded_db, headers):
    payload = {"customer_input": {"display_name": "需求新客户", "source": "INTRO"}, "request_type": "FIND_ACCOUNT", "target": "找号"}
    failed = seeded_client.post("/api/leads", json={**payload, "request_type": "INVALID"}, headers=headers)
    assert failed.status_code == 422
    seeded_db.expire_all()
    assert seeded_db.scalar(select(Customer).where(Customer.display_name == "需求新客户")) is None
    result = seeded_client.post("/api/leads", json=payload, headers=headers)
    assert result.status_code == 201, result.text
    customer = seeded_db.get(Customer, result.json()["customer_id"])
    assert customer is not None and customer.display_name == "需求新客户" and customer.source == "INTRO"


def test_lead_customer_draft_reuses_unique_customer_and_rejects_ambiguous_names(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="同名客户", source="旧来源", actor="pytest")
    seeded_db.commit()
    payload = {"customer_input": {"display_name": "同名客户", "source": "INTRO"}, "request_type": "FIND_ACCOUNT", "target": "找号"}
    result = seeded_client.post("/api/leads", json=payload, headers=headers)
    assert result.status_code == 201 and result.json()["customer_id"] == customer.id
    seeded_db.refresh(customer)
    assert customer.source == "旧来源"
    create_customer(seeded_db, display_name="同名客户", actor="pytest")
    seeded_db.commit()
    result = seeded_client.post("/api/leads", json=payload, headers=headers)
    assert result.status_code == 409


def test_lead_customer_draft_rolls_back_when_update_is_rejected(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="已有客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="找号", actor="pytest")
    lead.status = "CLOSED"
    seeded_db.commit()
    result = _write_lead(seeded_client, headers, f"/api/leads/{lead.id}", {"customer_input": {"display_name": "不应保留的客户", "source": "INTRO"}, "request_type": "INVALID"})
    assert result.status_code == 422
    seeded_db.expire_all()
    assert seeded_db.scalar(select(Customer).where(Customer.display_name == "不应保留的客户")) is None


def test_optional_lead_fields_can_be_completed_later(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    fields = list(seeded_db.scalars(select(OrderFormField).where(
        OrderFormField.order_type_code == "LEAD", OrderFormField.field_key.in_(["customer_id", "request_type", "target"]),
    )))
    seeded_db.commit()
    for field in fields:
        response = seeded_client.patch(f"/api/order-form-fields/{field.id}", json={"required": False}, headers=headers)
        assert response.status_code == 200, response.text
    created = seeded_client.post("/api/leads", json={}, headers=headers)
    assert created.status_code == 201, created.text
    lead = created.json()
    assert lead["customer_id"] is None and lead["request_type"] is None and lead["target"] is None
    customer = create_customer(seeded_db, display_name="补关联客户", actor="pytest")
    seeded_db.commit()
    updated = _write_lead(seeded_client, headers, f"/api/leads/{lead['id']}", {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "补充目标"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["customer_id"] == customer.id and updated.json()["target"] == "补充目标"


def test_conversion_waits_for_missing_customer_without_losing_order(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    customer = create_customer(seeded_db, display_name="待补客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    seed_catalog(seeded_db, actor="pytest")
    customer_field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "customer_id"))
    customer_field.required = False
    seeded_db.commit()
    created = seeded_client.post("/api/leads", json={"request_type": "FIND_ACCOUNT", "target": "目标"}, headers=headers)
    assert created.status_code == 201, created.text
    lead_id = created.json()["id"]
    pending = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/convert", {"order_no": order.order_no})
    assert pending.status_code == 200, pending.text
    assert pending.json()["status"] == "OPEN" and pending.json()["pending_conversion"] is True
    assert pending.json()["converted_order_id"] == order.id
    assert pending.json()["converted_order_no"] == order.order_no
    _, auth = _lead_employee(seeded_db, "lead.read", "lead.update", "lead.convert")
    claimed = seeded_client.post(f"/api/leads/{lead_id}/claim", headers=auth,
                                 json={"expected_revision": pending.json()["revision"]})
    assert claimed.status_code == 200 and claimed.json()["converted_order_no"] == order.order_no
    scheduled = seeded_client.post(f"/api/leads/{lead_id}/schedule", headers=auth,
                                    json={"next_followup_date": "2027-02-02", "expected_revision": claimed.json()["revision"]})
    assert scheduled.status_code == 200 and scheduled.json()["converted_order_no"] == order.order_no
    listed = seeded_client.get("/api/leads/page", headers=headers)
    assert listed.status_code == 200, listed.text
    assert next(row for row in listed.json()["items"] if row["id"] == lead_id)["order_profit"] is None
    assert _write_lead(seeded_client, headers, f"/api/leads/{lead_id}", {"customer_id": customer.id}).status_code == 200
    linked = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/convert", {"order_no": order.order_no})
    assert linked.status_code == 200 and linked.json()["status"] == "CONVERTED"


def test_conversion_fills_customer_in_one_step_from_convert_modal(seeded_client, seeded_db, headers):
    """转单弹窗补录客户：缺客户的需求带 customer_id 一次转单即完成，不再卡在待关联。"""
    from app.settings.field_definitions.catalog_seed import seed_catalog
    customer = create_customer(seeded_db, display_name="弹窗补录客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    seed_catalog(seeded_db, actor="pytest")
    customer_field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "customer_id"))
    customer_field.required = False
    seeded_db.commit()
    created = seeded_client.post("/api/leads", json={"request_type": "FIND_ACCOUNT", "target": "目标"}, headers=headers)
    assert created.status_code == 201, created.text
    lead_id = created.json()["id"]
    # 补录的客户即订单关联客户，一次转单成功，无跨客户确认。
    linked = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/convert", {"order_no": order.order_no, "customer_id": customer.id})
    assert linked.status_code == 200, linked.text
    assert linked.json()["status"] == "CONVERTED"
    assert linked.json()["customer_id"] == customer.id
    assert linked.json()["converted_order_id"] == order.id
    assert linked.json()["pending_conversion"] is False


def test_conversion_fill_customer_rejects_disabled_customer(seeded_client, seeded_db, headers):
    """转单补录的客户必须可用，停用客户不能用于一步转单。"""
    from app.domain.enums import CustomerStatus
    from app.settings.field_definitions.catalog_seed import seed_catalog
    customer = create_customer(seeded_db, display_name="停用补录客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    seed_catalog(seeded_db, actor="pytest")
    customer_field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "customer_id"))
    customer_field.required = False
    seeded_db.commit()
    created = seeded_client.post("/api/leads", json={"request_type": "FIND_ACCOUNT", "target": "目标"}, headers=headers)
    lead_id = created.json()["id"]
    customer = seeded_db.get(type(customer), customer.id)
    customer.status = CustomerStatus.DISABLED.value
    seeded_db.commit()
    response = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/convert", {"order_no": order.order_no, "customer_id": customer.id})
    assert response.status_code == 422, response.text


def test_closing_pending_conversion_discards_unconfirmed_order(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    customer = create_customer(seeded_db, display_name="待确认客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "customer_id"))
    field.required = False
    seeded_db.commit()
    created = seeded_client.post("/api/leads", json={"request_type": "FIND_ACCOUNT", "target": "需求"}, headers=headers)
    lead_id = created.json()["id"]
    assert _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/convert", {"order_no": order.order_no}).status_code == 200
    _, auth = _lead_employee(seeded_db, "lead.read", "lead.close")
    url = f"/api/leads/{lead_id}"
    hidden = seeded_client.get(url, headers=auth).json()
    assert hidden["pending_order_hidden"] and hidden["converted_order_id"] is None
    assert _write_lead(seeded_client, auth, url + "/close", {"reason": "不再需要"}).status_code == 403
    closed = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/close", {"reason": "不再需要"})
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "CLOSED" and closed.json()["converted_order_id"] is None
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "LEAD_CLOSE",
                                                     AuditLog.entity_id == closed.json()["lead_no"]))
    assert audit.before_json["converted_order_id"] == order.id


def test_closed_lead_can_link_missing_customer_without_rewriting_history(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEAD", OrderFormField.field_key == "customer_id"))
    field.required = False
    customer = create_customer(seeded_db, display_name="补录客户", actor="pytest")
    seeded_db.commit()
    created = seeded_client.post("/api/leads", json={"request_type": "FIND_ACCOUNT", "target": "原需求"}, headers=headers)
    assert created.status_code == 201, created.text
    lead_id = created.json()["id"]
    closed = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}/close", {"reason": "客户取消"})
    assert closed.status_code == 200, closed.text
    linked = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}", {"customer_id": customer.id})
    assert linked.status_code == 200, linked.text
    assert linked.json()["customer_id"] == customer.id and linked.json()["status"] == "CLOSED"
    edited = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}", {"target": "修改历史"})
    assert edited.status_code == 200 and edited.json()["status"] == "CLOSED"


def test_optional_conversion_order_can_be_linked_later(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    customer = create_customer(seeded_db, display_name="待关联客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="需求", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    seed_catalog(seeded_db, actor="pytest")
    field = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEADCONVERT", OrderFormField.field_key == "order_id"))
    seeded_db.commit()
    configured = seeded_client.patch(f"/api/order-form-fields/{field.id}", json={"required": False}, headers=headers)
    assert configured.status_code == 200, configured.text
    pending = _write_lead(seeded_client, headers, f"/api/leads/{lead.id}/convert", {})
    assert pending.status_code == 200, pending.text
    assert pending.json()["status"] == "OPEN" and pending.json()["pending_conversion"] is True and pending.json()["converted_order_id"] is None
    linked = _write_lead(seeded_client, headers, f"/api/leads/{lead.id}/convert", {"order_no": order.order_no})
    assert linked.status_code == 200, linked.text
    assert linked.json()["converted_order_id"] == order.id and linked.json()["pending_conversion"] is False


def test_close_reason_follows_configuration(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    reason = seeded_db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "LEADCLOSE", OrderFormField.field_key == "reason"))
    customer = create_customer(seeded_db, display_name="关闭测试", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="需求", actor="pytest")
    seeded_db.commit()
    saved = seeded_client.patch(f"/api/order-form-fields/{reason.id}", json={"required": False}, headers=headers)
    assert saved.status_code == 200, saved.text
    closed = _write_lead(seeded_client, headers, f"/api/leads/{lead.id}/close", {})
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "CLOSED" and closed.json()["closed_reason"] is None


@pytest.mark.parametrize("first_action", ["close", "convert"])
def test_competing_lead_actions_recheck_latest_status(concurrent_customer_factory, first_action):
    factory = concurrent_customer_factory
    with factory() as session:
        customer = create_customer(session, display_name="并发需求", actor="pytest")
        order = create_order(session, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest", customer_roles=[(customer.id, "BUYER")])
        lead = create_lead(session, customer_id=customer.id, request_type="FIND_ACCOUNT", target="测试", actor="pytest")
        lead_id, order_no = lead.id, order.order_no
        session.commit()

    def perform(session, action):
        if action == "close":
            close_lead(session, lead_id, reason="结束", actor="pytest")
        else:
            convert_lead(session, lead_id, order_no=order_no, actor="pytest")

    ready, proceed, waiting = Event(), Event(), Event()

    def competitor():
        with factory() as session:
            stale = session.get(CustomerLead, lead_id)
            assert stale.status == "OPEN"
            def before(_conn, _cursor, statement, _parameters, _context, _many):
                sql = statement.lower()
                if ("from customer_leads" in sql and "for update" in sql) or "update customer_leads" in sql:
                    waiting.set()
            event.listen(session.connection(), "before_cursor_execute", before)
            ready.set()
            assert proceed.wait(10)
            try:
                perform(session, "convert" if first_action == "close" else "close")
                session.commit()
                return "accepted"
            except Conflict:
                session.rollback()
                return "rejected"

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        future = executor.submit(competitor)
        try:
            assert ready.wait(10)
            perform(first, first_action)
            proceed.set()
            assert waiting.wait(10)
            first.commit()
            assert future.result(timeout=10) == "rejected"
        finally:
            proceed.set()
            first.rollback()
    with factory() as session:
        lead = session.get(CustomerLead, lead_id)
        assert lead.status == ("CLOSED" if first_action == "close" else "CONVERTED")
        assert (lead.converted_order_id is None) == (first_action == "close")
        assert (lead.closed_reason is None) == (first_action == "convert")


def test_lead_conversion_waits_for_order_removal(concurrent_customer_factory):
    factory = concurrent_customer_factory
    with factory() as session:
        customer = create_customer(session, display_name="转单并发", actor="pytest")
        order = create_order(session, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest")
        lead = create_lead(session, customer_id=customer.id, request_type="FIND_ACCOUNT", target="测试", actor="pytest")
        lead_id, order_id, order_no = lead.id, order.id, order.order_no
        session.commit()
    checking = Event()

    def convert():
        with factory() as session:
            def observe(_conn, _cursor, statement, _parameters, _context, _many):
                if "from orders" in statement.lower():
                    checking.set()
            event.listen(session.connection(), "before_cursor_execute", observe)
            convert_lead(session, lead_id, order_no=order_no, actor="pytest")
            session.commit()

    with factory() as removing, ThreadPoolExecutor(max_workers=1) as executor:
        order = removing.scalar(select(Order).where(Order.id == order_id).with_for_update())
        future = executor.submit(convert)
        assert checking.wait(10), "转单未到达订单读取"
        with pytest.raises(FutureTimeout):
            future.result(timeout=0.5)
        removing.delete(order)
        removing.commit()
        with pytest.raises(NotFound, match="订单不存在"):
            future.result(timeout=10)
    with factory() as session:
        lead = session.get(CustomerLead, lead_id)
        assert lead.status == "OPEN" and lead.converted_order_id is None


def test_import_revert_waits_for_lead_conversion(concurrent_customer_factory):
    from app.business.orders.importing.execute import execute_order_import
    from app.business.orders.importing.history.revert import revert_import
    from app.business.orders.importing.parsing.parser import parse_order_import
    from app.core.security import CurrentUser

    factory = concurrent_customer_factory
    with factory() as session:
        employee = session.scalar(select(User).where(User.username == "pytest"))
        user = CurrentUser.build(id=employee.id, username="pytest", roles=["ADMIN"], owner_scope="ALL")
        content = "订单号,业务类型,入库时间,订单备注\nDG0957,代挂,2026-07-30,导入备注\n".encode()
        batch = execute_order_import(session, parse_order_import("订单.csv", content), existing="skip", sections=set(), user=user)
        customer = create_customer(session, display_name="转单客户", actor="pytest")
        lead = create_lead(session, customer_id=customer.id, request_type="FIND_ACCOUNT", target="测试", actor="pytest")
        batch_id, lead_id = batch["batch_id"], lead.id
        session.commit()
    waiting = Event()

    def revert():
        with factory() as session:
            def observe(_conn, _cursor, statement, _parameters, _context, _many):
                sql = statement.lower()
                if "from orders" in sql and "for update" in sql:
                    waiting.set()
            event.listen(session.connection(), "before_cursor_execute", observe)
            revert_import(session, batch_id, user)
            session.commit()

    with factory() as converting, ThreadPoolExecutor(max_workers=1) as executor:
        convert_lead(converting, lead_id, order_no="DG0957", confirmed_order_no="DG0957", actor="pytest", user=user)
        future = executor.submit(revert)
        assert waiting.wait(10), "撤回未到达订单锁"
        with pytest.raises(FutureTimeout):
            future.result(timeout=0.5)
        converting.commit()
        with pytest.raises(Validation, match="其他业务关联"):
            future.result(timeout=10)
    with factory() as session:
        order = session.scalar(select(Order).where(Order.order_no == "DG0957"))
        lead = session.get(CustomerLead, lead_id)
        assert order is not None and lead.status == "CONVERTED" and lead.converted_order_id == order.id


@pytest.mark.parametrize("second_action", ["merge", "create_lead", "update", "disable"])
def test_customer_merge_serializes_competing_writes(concurrent_customer_factory, second_action):
    factory = concurrent_customer_factory
    with factory() as session:
        source = create_customer(session, display_name="源客户", actor="pytest")
        target = create_customer(session, display_name="目标客户", actor="pytest")
        other = create_customer(session, display_name="另一目标", actor="pytest")
        order = create_order(session, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest", customer_roles=[(source.id, "SELLER")])
        source_id, target_id, other_id, order_id = source.id, target.id, other.id, order.id
        session.commit()
    ready, proceed, waiting = Event(), Event(), Event()

    def competitor():
        with factory() as session:
            stale = session.get(Customer, source_id)
            assert stale.status == "ACTIVE"
            def before(_conn, _cursor, statement, _parameters, _context, _many):
                sql = statement.lower()
                if ("from customers" in sql and ("for update" in sql or "for key share" in sql)) or "update customers" in sql or "insert into customer_leads" in sql:
                    waiting.set()
            event.listen(session.connection(), "before_cursor_execute", before)
            ready.set()
            assert proceed.wait(10)
            try:
                if second_action == "merge":
                    merge_customers(session, source_customer_id=source_id, target_customer_id=other_id, reason="重复", actor="pytest")
                elif second_action == "create_lead":
                    create_lead(session, customer_id=source_id, request_type="FIND_ACCOUNT", target="测试", actor="pytest")
                elif second_action == "update":
                    update_customer(session, source_id, display_name="不应写入", actor="pytest")
                else:
                    set_customer_status(session, source_id, "DISABLED", actor="pytest")
                session.commit()
                return "accepted"
            except (Conflict, Validation):
                session.rollback()
                return "rejected"

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        future = executor.submit(competitor)
        try:
            assert ready.wait(10)
            merge_customers(first, source_customer_id=source_id, target_customer_id=target_id, reason="重复", actor="pytest")
            proceed.set()
            assert waiting.wait(10)
            first.commit()
            assert future.result(timeout=10) == "rejected"
        finally:
            proceed.set()
            first.rollback()
    with factory() as session:
        source = session.get(Customer, source_id)
        assert source.status == "MERGED" and source.merged_into_id == target_id
        assert source.display_name == "源客户"
        assert session.scalar(select(OrderCustomerRole.customer_id).where(OrderCustomerRole.order_id == order_id)) == target_id
        assert not session.scalars(select(CustomerLead).where(CustomerLead.customer_id == source_id)).all()


def test_merge_waits_for_new_lead_then_migrates_it(concurrent_customer_factory):
    factory = concurrent_customer_factory
    with factory() as session:
        source = create_customer(session, display_name="源客户", actor="pytest")
        target = create_customer(session, display_name="目标客户", actor="pytest")
        source_id, target_id = source.id, target.id
        session.commit()
    reached = Event()

    def merge():
        with factory() as session:
            def before(_conn, _cursor, statement, _parameters, _context, _many):
                sql = statement.lower()
                if ("from customers" in sql and "for update" in sql) or "update customers" in sql:
                    reached.set()
            event.listen(session.connection(), "before_cursor_execute", before)
            merge_customers(session, source_customer_id=source_id, target_customer_id=target_id, reason="重复", actor="pytest")
            session.commit()

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        lead = create_lead(first, customer_id=source_id, request_type="FIND_ACCOUNT", target="并发需求", actor="pytest")
        lead_id = lead.id
        future = executor.submit(merge)
        try:
            assert reached.wait(10)
            first.commit()
            future.result(timeout=10)
        finally:
            first.rollback()
    with factory() as session:
        assert session.get(CustomerLead, lead_id).customer_id == target_id


def test_lead_conditional_field_can_depend_on_core_fields(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="条件需求客户", actor="pytest")
    seeded_db.add(OrderFormField(order_type_code="LEAD", field_key="request_type", label="需求类型",
                                 field_type="SELECT", is_active=True, is_custom=False, created_by="pytest", updated_by="pytest"))
    note = create_order_form_field(seeded_db, order_type_code="LEAD", field_key="request_note",
                                   label="需求说明", actor="pytest")
    note.required_when = {"field": "request_type", "op": "eq", "values": ["FIND_ACCOUNT"]}
    seeded_db.commit()
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "测试"}
    missing = seeded_client.post("/api/leads", json=payload, headers=headers)
    assert missing.status_code == 422, missing.text
    assert "request_note" in missing.text
    saved = seeded_client.post("/api/leads", json={**payload, "extra_values": {"request_note": "指定条件"}}, headers=headers)
    assert saved.status_code == 201, saved.text


@pytest.mark.parametrize(("action", "scope", "dependency"), [
    ("close", "LEADCLOSE", "reason"), ("convert", "LEADCONVERT", "order_id"),
])
def test_lead_action_conditional_field_can_depend_on_core_fields(seeded_client, seeded_db, headers, action, scope, dependency):
    customer = create_customer(seeded_db, display_name="操作条件客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="测试", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    seeded_db.add(OrderFormField(order_type_code=scope, field_key=dependency, label="操作字段", field_type="TEXT",
                                 is_active=True, is_custom=False, created_by="pytest", updated_by="pytest"))
    note = create_order_form_field(seeded_db, order_type_code=scope, field_key="action_note", label="操作说明", actor="pytest")
    note.required_when = {"field": dependency, "op": "filled"}
    seeded_db.commit()
    payload = {"reason": "关闭"} if action == "close" else {"order_no": order.order_no}
    url = f"/api/leads/{lead.id}/{action}"
    missing = _write_lead(seeded_client, headers, url, payload)
    assert missing.status_code == 422, missing.text
    saved = _write_lead(seeded_client, headers, url, {**payload, "extra_values": {"action_note": "已核对"}})
    assert saved.status_code == 200, saved.text


@pytest.mark.parametrize(("action", "scope", "field_key"), [
    ("close", "LEADCLOSE", "close_note"),
    ("convert", "LEADCONVERT", "convert_note"),
])
def test_lead_actions_validate_only_their_own_fields(seeded_client, seeded_db, headers, action, scope, field_key):
    customer = create_customer(seeded_db, display_name="字段配置客户", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")])
    for field_scope, key in [("LEAD", "request_note"), ("LEADCLOSE", "close_note"), ("LEADCONVERT", "convert_note")]:
        create_order_form_field(seeded_db, order_type_code=field_scope, field_key=key,
                                label=key, required=True, actor="pytest")
    create_order_form_field(seeded_db, order_type_code="LEAD", field_key="optional_note",
                            label="补充说明", required=False, actor="pytest")
    seeded_db.commit()
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "测试", "budget": "123.45", "note": "初始备注"}
    missing = seeded_client.post("/api/leads", json=payload, headers=headers)
    assert missing.status_code == 422, missing.text
    assert "request_note" in missing.text
    created = seeded_client.post("/api/leads", json={**payload, "extra_values": {"request_note": "建档凭据", "optional_note": "原备注"}}, headers=headers)
    assert created.status_code == 201, created.text
    lead_id = created.json()["id"]
    lead_no = created.json()["lead_no"]
    create_audit = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "lead", AuditLog.entity_id == lead_no, AuditLog.action == "LEAD_CREATE")).first()
    assert create_audit.after_json["target"] == "测试"
    assert create_audit.after_json["budget"] == "123.45"
    assert create_audit.after_json["owner_id"] == created.json()["owner_id"]
    assert create_audit.after_json["note"] == "初始备注"
    assert create_audit.after_json["extra_values"] == {"request_note": "建档凭据", "optional_note": "原备注"}
    edited = _write_lead(seeded_client, headers, f"/api/leads/{lead_id}", {"budget": "250.50", "target": "新目标", "extra_values": {"request_note": "更新凭据", "optional_note": None}})
    assert edited.status_code == 200, edited.text
    edit_audit = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "lead", AuditLog.entity_id == lead_no, AuditLog.action == "LEAD_UPDATE").order_by(AuditLog.id.desc())).first()
    assert edit_audit.before_json["extra_values"] == {"request_note": "建档凭据", "optional_note": "原备注"}
    assert edit_audit.after_json["extra_values"] == {"request_note": "更新凭据", "optional_note": None}
    assert (edit_audit.before_json["budget"], edit_audit.after_json["budget"]) == ("123.45", "250.50")
    assert (edit_audit.before_json["target"], edit_audit.after_json["target"]) == ("测试", "新目标")
    assert "optional_note" not in edited.json()["extra_values"]
    url = f"/api/leads/{lead_id}/{action}"
    action_payload = {"reason": "结束"} if action == "close" else {"order_no": order.order_no}
    missing_action = _write_lead(seeded_client, headers, url, action_payload)
    assert missing_action.status_code == 422, missing_action.text
    assert field_key in missing_action.text
    done = _write_lead(seeded_client, headers, url, {**action_payload, "extra_values": {field_key: "操作凭据"}})
    assert done.status_code == 200, done.text
    if action == "close":
        assert done.json()["status"] == "CLOSED"
        assert done.json()["converted_order_id"] is None
    assert done.json()["extra_values"] == {"request_note": "更新凭据", field_key: "操作凭据"}
    action_audit = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "lead", AuditLog.entity_id == lead_no, AuditLog.action == f"LEAD_{action.upper()}").order_by(AuditLog.id.desc())).first()
    assert action_audit.after_json["extra_values"] == {field_key: "操作凭据"}


def test_customer_center_displays_creator_name_and_preserves_account(seeded_client, seeded_db, headers):
    creator = seeded_db.get(User, 1)
    creator.display_name = "小轩"
    customer = create_customer(seeded_db, display_name="客户", actor=creator.username)
    party = create_counterparty(seeded_db, display_name="合作方", type="PEER", actor=creator.username)
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="需求", actor=creator.username)
    seeded_db.commit()
    for path, target in (("/api/customers", customer), ("/api/counterparties/page", party), ("/api/leads/page", lead)):
        response = seeded_client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        row = next(item for item in response.json()["items"] if item["id"] == target.id)
        assert row["created_by"] == creator.username
        assert row["creator_display_name"] == "小轩"
    for path in (f"/api/customers/{customer.id}/detail", f"/api/counterparties/{party.id}"):
        response = seeded_client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        row = response.json().get("customer", response.json())
        assert row["creator_display_name"] == "小轩"


def test_customer_center_creation_period_filters_lists_summaries_and_export(seeded_client, seeded_db, headers):
    customers = [create_customer(seeded_db, display_name=f"周期客户{index}", actor="pytest") for index in range(2)]
    parties = [create_counterparty(seeded_db, display_name=f"周期合作方{index}", type="PEER", actor="pytest") for index in range(2)]
    leads = [create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target=f"周期需求{index}", actor="pytest") for index, customer in enumerate(customers)]
    for group in (customers, parties, leads):
        group[0].created_at = datetime(2026, 12, 15, 23, 59, 59)
        group[1].created_at = datetime(2026, 12, 16, 0, 0, 0)
    seeded_db.flush()
    params = {"created_from": "2026-11-16", "created_to": "2026-12-15"}
    for path, target in (("/api/customers", customers[0]), ("/api/counterparties/page", parties[0]), ("/api/leads/page", leads[0])):
        response = seeded_client.get(path, params=params, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["total"] == 1
        assert [item["id"] for item in response.json()["items"]] == [target.id]
        if path == "/api/leads/page":
            assert response.json()["items"][0]["order_profit"] is None
    counts = seeded_client.get("/api/counterparties/page", params={**params, "today_date": "2026-12-15"}, headers=headers).json()
    assert (counts["total"], counts["total_count"], counts["month_count"], counts["today_count"]) == (1, 2, 1, 1)
    # 今天在所选期次之外，空期次也不能把历史总数和今日新增清零。
    today = {"today_date": "2026-12-16"}
    summary = seeded_client.get("/api/customers/summary", params={**today, "keyword": "周期客户"}, headers=headers).json()
    assert (summary["total_count"], summary["today_count"]) == (2, 1)
    previous = {"created_from": "2026-10-16", "created_to": "2026-11-15"}
    for dates, expected in (({}, 2), (params, 1), (previous, 0)):
        response = seeded_client.get("/api/counterparties/page", params={**today, "keyword": "周期合作方", **dates}, headers=headers)
        assert response.status_code == 200, response.text
        data = response.json()
        assert (data["total"], data["total_count"], data["today_count"]) == (expected, 2, 1)
    summary = seeded_client.get("/api/leads/summary", params=params, headers=headers)
    assert summary.json() == {"total_count": 1, "open_count": 1}
    exported = seeded_client.get("/api/customers/export.csv", params=params, headers=headers)
    assert "周期客户0" in exported.text and "周期客户1" not in exported.text
    assert seeded_client.get("/api/customers", params={"created_from": "2026-12-16", "created_to": "2026-12-15"}, headers=headers).status_code == 422


@pytest.mark.parametrize("descending", [False, True])
def test_customer_export_matches_list_order_and_filters(seeded_client, seeded_db, headers, descending):
    customers = [create_customer(seeded_db, display_name=f"导出排序{index}", actor="pytest") for index in range(3)]
    customers[0].created_at = datetime(2026, 1, 1, 10)
    customers[1].created_at = datetime(2026, 1, 2, 10)
    customers[2].created_at = datetime(2026, 1, 2, 10)
    create_customer(seeded_db, display_name="不属于筛选", actor="pytest")
    seeded_db.flush()
    params = {"keyword": "导出排序", "sort_desc": str(descending).lower()}
    listed = seeded_client.get("/api/customers", params=params, headers=headers)
    exported = seeded_client.get("/api/customers/export.csv", params=params, headers=headers)
    assert listed.status_code == 200, listed.text
    assert exported.status_code == 200, exported.text
    rows = list(csv.DictReader(io.StringIO(exported.content.decode("utf-8-sig"))))
    assert [row["客户编号"] for row in rows] == [item["customer_no"] for item in listed.json()["items"]]


def test_custom_lead_type_can_be_used_in_new_lead(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    customer = create_customer(seeded_db, display_name="新增需求客户", owner_id=9, actor="pytest")
    added = seeded_client.post("/api/option-sets/LEAD_TYPE/items", json={"label": "租号"}, headers=headers)
    assert added.status_code == 201, added.text
    code = next(item["value"] for item in added.json()["options"] if item["label"] == "租号")
    created = seeded_client.post("/api/leads", json={"customer_id": customer.id, "request_type": code, "target": "测试需求"}, headers=headers)
    assert created.status_code == 201, created.text
    assert created.json()["request_type"] == code
    invalid = seeded_client.post("/api/leads", json={"customer_id": customer.id, "request_type": "INVALID", "target": "测试需求"}, headers=headers)
    assert invalid.status_code in (400, 422)


def test_lead_type_can_be_disabled_reordered_and_deleted(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.catalog_seed import seed_catalog
    seed_catalog(seeded_db, actor="pytest")
    customer = create_customer(seeded_db, display_name="停用类型客户", owner_id=9, actor="pytest")
    response = seeded_client.post("/api/option-sets/LEAD_TYPE/items", json={"label": "租号"}, headers=headers)
    assert response.status_code == 201, response.text
    options = response.json()["options"]
    custom = options[-1]
    lead = seeded_client.post("/api/leads", json={"customer_id": customer.id, "request_type": custom["value"], "target": "历史需求"}, headers=headers)
    assert lead.status_code == 201, lead.text
    invalid_defaults = [{**options[0], "is_default": True}, {**options[1], "is_default": True}, *options[2:]]
    multiple = seeded_client.put("/api/option-sets/LEAD_TYPE", json={"options": invalid_defaults, "expected_options": options}, headers=headers)
    assert multiple.status_code in (400, 422)
    disabled_default = [{**custom, "disabled": True, "is_default": True}, *options[:-1]]
    invalid_default = seeded_client.put("/api/option-sets/LEAD_TYPE", json={"options": disabled_default, "expected_options": options}, headers=headers)
    assert invalid_default.status_code in (400, 422)
    reordered = [{**custom, "disabled": True}, *options[:-1]]
    updated = seeded_client.put("/api/option-sets/LEAD_TYPE", json={"options": reordered, "expected_options": options}, headers=headers)
    assert updated.status_code == 200, updated.text
    assert updated.json()["options"] == reordered
    invalid = seeded_client.post("/api/leads", json={"customer_id": customer.id, "request_type": custom["value"], "target": "新需求"}, headers=headers)
    assert invalid.status_code in (400, 422)
    deleted = seeded_client.put("/api/option-sets/LEAD_TYPE", json={"options": reordered[1:], "expected_options": reordered}, headers=headers)
    assert deleted.status_code == 200, deleted.text
    saved = seeded_client.get(f"/api/leads/{lead.json()['id']}", headers=headers)
    assert saved.status_code == 200 and saved.json()["request_type"] == custom["value"]
    archives = seeded_client.get("/api/option-sets/OPTION_ITEM_ARCHIVE", headers=headers).json()["options"]
    assert any(item["value"] == f"LEAD_TYPE:{custom['value']}" and item["label"] == "租号" for item in archives)


@pytest.mark.parametrize("deleted", [False, True])
def test_edit_preserves_historical_lead_type_but_cannot_select_it_again(seeded_client, seeded_db, headers, deleted):
    from app.settings.field_definitions.catalog_seed import seed_catalog

    seed_catalog(seeded_db, actor="pytest")
    customer = create_customer(seeded_db, display_name="历史类型需求客户", actor="pytest")
    added = seeded_client.post("/api/option-sets/LEAD_TYPE/items", json={"label": "租号"}, headers=headers)
    options = added.json()["options"]
    custom = options[-1]
    created = seeded_client.post("/api/leads", headers=headers, json={
        "customer_id": customer.id, "request_type": custom["value"], "target": "历史资料",
    }).json()
    changed = options[:-1] if deleted else [*options[:-1], {**custom, "disabled": True}]
    result = seeded_client.put("/api/option-sets/LEAD_TYPE", headers=headers,
                               json={"options": changed, "expected_options": options})
    assert result.status_code == 200, result.text
    url = f"/api/leads/{created['id']}"
    saved = seeded_client.patch(url, headers=headers, json={
        "request_type": custom["value"], "expected_revision": created["revision"], "note": "只改备注",
    })
    assert saved.status_code == 200, saved.text
    assert (saved.json()["request_type"], saved.json()["note"]) == (custom["value"], "只改备注")
    assert _write_lead(seeded_client, headers, url, {"request_type": options[0]["value"]}).is_success
    assert _write_lead(seeded_client, headers, url, {"request_type": custom["value"]}).status_code == 422


def test_lead_lifecycle_and_manual_order_conversion(seeded_client, seeded_db, headers):
    customer = create_customer(
        seeded_db, display_name="需求客户", owner_id=9, actor="pytest"
    )

    created = seeded_client.post(
        "/api/leads",
        json={
            "customer_id": customer.id,
            "request_type": "FIND_ACCOUNT",
            "budget": "2000.00",
            "target": "王者荣耀 安卓区",
            "note": "优先找带二次号",
        },
        headers=headers,
    )
    assert created.status_code == 201, created.text
    lead = created.json()
    assert lead["lead_no"].startswith("REQ")
    assert lead["status"] == "OPEN"
    assert lead["customer_display_name"] == "需求客户"
    detail = seeded_client.get(f"/api/leads/{lead['id']}", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json()["lead_no"] == lead["lead_no"]

    listed = seeded_client.get(
        "/api/leads/page",
        params={"customer_id": customer.id, "status": "OPEN"},
        headers=headers,
    )
    assert listed.status_code == 200, listed.text
    assert [item["lead_no"] for item in listed.json()["items"]] == [lead["lead_no"]]
    assert listed.json()["items"][0]["customer_display_name"] == "需求客户"

    paged = seeded_client.get(
        "/api/leads/page",
        params={"limit": 10, "offset": 0},
        headers=headers,
    )
    assert paged.status_code == 200, paged.text
    page = paged.json()
    assert page["total"] == 1
    assert page["limit"] == 10
    assert page["offset"] == 0
    assert page["items"][0]["customer_display_name"] == "需求客户"

    updated = _write_lead(seeded_client, headers, f"/api/leads/{lead['id']}", {"budget": "2500.00", "target": "王者荣耀 安卓区 需要可换绑"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["budget"] == "2500.00"

    order = create_order(
        seeded_db, order_type="HS", trade_date=date(2026, 10, 17), actor="pytest", customer_roles=[(customer.id, "BUYER")]
    )
    legacy = _write_lead(seeded_client, headers, f"/api/leads/{lead['id']}/convert", {"order_id": order.id})
    assert legacy.status_code == 422, legacy.text
    missing = _write_lead(seeded_client, headers, f"/api/leads/{lead['id']}/convert", {"order_no": "HS-NOT-FOUND"})
    assert missing.status_code == 404, missing.text
    converted = _write_lead(seeded_client, headers, f"/api/leads/{lead['id']}/convert", {"order_no": f"  {order.order_no.lower()}  "})
    assert converted.status_code == 200, converted.text
    assert converted.json()["status"] == "CONVERTED"
    assert converted.json()["converted_order_id"] == order.id


def test_lead_keyword_search_escapes_like_wildcards(seeded_client, seeded_db, headers):
    """需求目标含 `_` 时按字面匹配，不把 `_` 当单字符通配误命中。"""
    customer = create_customer(
        seeded_db, display_name="需求搜索客户", owner_id=9, actor="pytest"
    )
    hit = seeded_client.post(
        "/api/leads",
        json={"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "王者_安卓"},
        headers=headers,
    )
    assert hit.status_code == 201, hit.text
    seeded_client.post(
        "/api/leads",
        json={"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "王者X安卓"},
        headers=headers,
    )

    listed = seeded_client.get(
        "/api/leads/page", params={"keyword": "王者_安卓"}, headers=headers
    )
    assert listed.status_code == 200, listed.text
    assert [item["id"] for item in listed.json()["items"]] == [hit.json()["id"]]


def test_update_lead_rejects_owner_transfer_for_scoped_user(seeded_client, seeded_db, headers):
    employee, auth = _lead_employee(seeded_db, "lead.read", "lead.update", scope="SELF")
    customer = create_customer(seeded_db, display_name="转交需求客户", owner_id=employee.id, actor="pytest")
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "测试"}
    outside = seeded_client.post("/api/leads", json=payload, headers=headers).json()
    hidden = seeded_client.patch(f"/api/leads/{outside['id']}", headers=auth,
                                 json={"owner_id": employee.id, "expected_revision": outside["revision"]})
    assert hidden.status_code == 404, hidden.text
    own = seeded_client.post("/api/leads", json={**payload, "owner_id": employee.id}, headers=headers).json()
    response = _write_lead(seeded_client, auth, f"/api/leads/{own['id']}", {"owner_id": None})
    assert response.status_code == 403, response.text


def test_cross_customer_conversion_needs_explicit_confirmation(seeded_client, seeded_db, headers):
    buyer = create_customer(seeded_db, display_name="还款客户", actor="pytest")
    other = create_customer(seeded_db, display_name="另一客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=buyer.id, request_type="FIND_ACCOUNT", target="找号", actor="pytest")
    own = create_order(seeded_db, order_type="HS", trade_date=date.today(), actor="pytest", customer_roles=[(buyer.id, "BUYER")])
    foreign = create_order(seeded_db, order_type="HS", trade_date=date.today(), actor="pytest", customer_roles=[(other.id, "BUYER")])
    url = f"/api/leads/{lead.id}/convert"
    denied = _write_lead(seeded_client, headers, url, {"order_no": foreign.order_no})
    assert denied.status_code == 409 and lead.status == "OPEN"
    options = seeded_client.get(f"/api/leads/{lead.id}/order-options", headers=headers).json()
    assert options == [own.order_no]
    wrong_confirmation = _write_lead(seeded_client, headers, url, {"order_no": foreign.order_no, "confirmed_order_no": own.order_no})
    assert wrong_confirmation.status_code == 409

    confirmed = _write_lead(seeded_client, headers, url, {"order_no": foreign.order_no, "confirmed_order_no": foreign.order_no})
    assert confirmed.status_code == 200 and confirmed.json()["converted_order_id"] == foreign.id
    audit = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_id == lead.lead_no, AuditLog.action == "LEAD_CONVERT")).one()
    assert audit.after_json["cross_customer_confirmed"] and audit.after_json["customer_id"] == buyer.id


def test_my_lead_todos_filter_assignment_due_date_and_status(seeded_client, seeded_db):
    from datetime import timedelta
    from zoneinfo import ZoneInfo

    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    admin = seeded_db.scalar(select(User).where(User.username == "admin"))
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    identity = CurrentUser.build(id=admin.id, username=admin.username, roles=["ADMIN"])
    headers = {"Authorization": f"Bearer {build_access_token(identity)}"}
    customer = create_customer(seeded_db, display_name="待办客户", actor="pytest")
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "跟进安排"}
    def register(due, assignee):
        response = seeded_client.post("/api/leads", headers=headers, json={
            **payload, "followup_user_id": assignee, "next_followup_date": due.isoformat() if due else None,
        })
        assert response.status_code == 201, response.text
        return response.json()["id"]

    def ids(bucket):
        params = {"customer_id": customer.id, "todo": bucket}
        response = seeded_client.get("/api/leads/page", headers=headers, params=params)
        assert response.status_code == 200, response.text
        return [lead["id"] for lead in response.json()["items"]]

    overdue = register(today - timedelta(days=1), admin.id)
    due = register(today, admin.id)
    future = register(today + timedelta(days=1), admin.id)
    undated = register(None, admin.id)
    unassigned = register(today, None)
    assert ids("ALL") == [overdue, due, future, undated]
    assert ids("TODAY") == [due]
    assert ids("OVERDUE") == [overdue]
    assert ids("UNDATED") == [undated]
    summary = seeded_client.get("/api/leads/summary", params={"todo": "ALL", "keyword": "跟进安排"}, headers=headers).json()
    assert (summary["today_count"], summary["overdue_count"]) == (len(ids("TODAY")), len(ids("OVERDUE")))
    claim_url = f"/api/leads/{unassigned}/claim"
    claim_body = {"expected_revision": seeded_client.get(f"/api/leads/{unassigned}", headers=headers).json()["revision"]}
    claimed = seeded_client.post(claim_url, headers=headers, json=claim_body)
    assert claimed.status_code == 200, claimed.text
    assert claimed.json()["next_followup_date"] == today.isoformat()
    assert set(ids("TODAY")) == {due, unassigned}
    assert ids("UNASSIGNED") == []
    assert seeded_client.post(claim_url, headers=headers, json=claim_body).status_code == 200
    assert seeded_client.get(f"/api/leads/{unassigned}/followups", headers=headers).json() == []
    response = _write_lead(seeded_client, headers, f"/api/leads/{due}", {"followup_user_id": None, "next_followup_date": None})
    assert response.status_code == 200, response.text
    assert ids("TODAY") == [unassigned]
    for status, lead_id in [("CLOSED", overdue), ("CONVERTED", future)]:
        seeded_db.get(CustomerLead, lead_id).status = status
    seeded_db.commit()
    assert ids("ALL") == [unassigned, undated]
    row = seeded_client.get(f"/api/leads/{undated}", headers=headers).json()
    schedule = {"next_followup_date": (today - timedelta(days=12)).isoformat(), "expected_revision": row["revision"]}
    url = f"/api/leads/{undated}/schedule"
    assert seeded_client.post(url, headers=headers, json=schedule).status_code == 200
    assert seeded_client.post(url, headers=headers, json=schedule).status_code == 409
    assert ids("UNDATED") == []
    assert ids("OVERDUE") == [undated]
    late = seeded_client.get("/api/leads/page", params={"todo": "OVERDUE", "customer_id": customer.id}, headers=headers).json()
    assert late["items"][0]["overdue_days"] == 12
    assert seeded_client.get(f"/api/leads/{undated}/followups", headers=headers).json() == []


def test_followup_history_profile_reschedule_and_unassigned(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="待办跟进验证", actor="pytest")
    created = seeded_client.post("/api/leads", headers=headers, json={
        "customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "跟进验证", "next_followup_date": "2027-02-02",
    }).json()
    base = f"/api/leads/{created['id']}"
    query = {"todo": "UNASSIGNED", "customer_id": customer.id}
    assert seeded_client.get("/api/leads/page", params=query, headers=headers).json()["total"] == 1
    payload = {"note": " 已确认预算 ", "expected_revision": created["revision"]}
    write = {**headers, "Idempotency-Key": uuid4().hex}
    saved = seeded_client.post(base + "/followups", headers=write, json=payload)
    assert saved.status_code == 201, saved.text
    assert saved.json()["note"] == "已确认预算"
    assert saved.json()["next_followup_date"] == "2027-02-02"
    assert seeded_client.post(base + "/followups", headers=write, json=payload).json() == saved.json()
    latest = seeded_client.get(base, headers=headers).json()
    assert latest["revision"] != created["revision"]
    updated = seeded_client.post(base + "/followups", headers={**headers, "Idempotency-Key": uuid4().hex},
                                 json={"expected_revision": latest["revision"], "note": "周五继续",
                                       "next_followup_date": "2027-02-05"})
    assert updated.status_code == 201, updated.text
    assert seeded_client.get(base, headers=headers).json()["next_followup_date"] == "2027-02-05"
    history = seeded_client.get(base + "/followups", headers=headers).json()
    assert [row["note"] for row in history] == ["周五继续", "已确认预算"]
    assert seeded_client.get(f"/api/wechat/customers/{customer.id}/latest-followup", headers=headers).json() == history[0]
    stale = seeded_client.post(base + "/followups", headers={**headers, "Idempotency-Key": uuid4().hex}, json=payload)
    assert stale.status_code == 409


def test_claim_requires_the_unassigned_lead_version_seen_by_the_recipient(seeded_client, seeded_db, headers):
    _, auth = _lead_employee(seeded_db, "lead.read", "lead.update")
    customer = create_customer(seeded_db, display_name="认领前客户", actor="pytest")
    other = create_customer(seeded_db, display_name="改绑后客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="原意向", actor="pytest")
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    listed = seeded_client.get("/api/leads/page?todo=UNASSIGNED", headers=auth).json()["items"][0]
    changed = _write_lead(seeded_client, headers, url, {"customer_id": other.id, "target": "新意向"}).json()
    stale = seeded_client.post(url + "/claim", headers=auth, json={"expected_revision": listed["revision"]})
    assert stale.status_code == 409, stale.text
    assert seeded_client.post(url + "/claim", headers=auth).status_code == 422
    assert seeded_client.get(url, headers=auth).json()["followup_user_id"] is None
    accepted = seeded_client.post(url + "/claim", headers=auth, json={"expected_revision": changed["revision"]})
    assert accepted.status_code == 200 and accepted.json()["customer_id"] == other.id


@pytest.mark.parametrize("legacy", [False, True])
def test_customer_history_keeps_lead_followups_with_their_original_customer(seeded_client, seeded_db, headers, legacy):
    from app.shared.audit import record_audit

    first = create_customer(seeded_db, display_name="甲客户", actor="pytest")
    second = create_customer(seeded_db, display_name="乙客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=first.id, request_type="FIND_ACCOUNT", target="历史跟进", actor="pytest")
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    before = seeded_client.get(url, headers=headers).json()
    if legacy:
        record_audit(seeded_db, action="LEAD_FOLLOWUP", entity_type="lead_followup", entity_id=lead.id, actor="pytest",
                     after={"note": "仅联系过甲客户", "employee": "员工", "next_followup_date": None})
        note = seeded_client.get(url + "/followups", headers=headers).json()[0]
    else:
        note = seeded_client.post(url + "/followups", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"expected_revision": before["revision"], "note": "仅联系过甲客户"}).json()
        assert seeded_db.get(AuditLog, note["id"]).after_json["customer_id"] == first.id
    assert seeded_client.get(f"/api/wechat/customers/{first.id}/latest-followup", headers=headers).json() == note
    current = seeded_client.get(url, headers=headers).json()
    listed = seeded_client.get("/api/leads/page", headers=headers).json()["items"][0]
    assert listed["revision"] == current["revision"] != before["revision"]
    stale = seeded_client.patch(url, headers=headers, json={"customer_id": second.id, "expected_revision": before["revision"]})
    assert stale.status_code == 409
    changed = seeded_client.patch(url, headers=headers, json={"customer_id": second.id, "expected_revision": current["revision"]})
    assert changed.status_code == 200, changed.text
    assert seeded_client.get(f"/api/wechat/customers/{first.id}/followups", headers=headers).json()["items"] == [note]
    assert seeded_client.get(f"/api/wechat/customers/{second.id}/latest-followup", headers=headers).json() is None
    assert seeded_client.get(url + "/followups", headers=headers).json() == [note]
    assert seeded_client.get(url, params={"customer_id": first.id}, headers=headers).status_code == 409
    for customer, expected in [(first, [note]), (second, [])]:
        scoped = seeded_client.get(url + "/followups", params={"customer_id": customer.id}, headers=headers)
        assert scoped.json() == expected


def test_legacy_followup_with_unrecoverable_reassignment_stays_on_lead_only(seeded_client, seeded_db, headers):
    from app.shared.audit import record_audit

    customer = create_customer(seeded_db, display_name="历史客户", actor="pytest")
    lead = CustomerLead(lead_no="REQ0099", customer_id=customer.id, request_type="FIND_ACCOUNT", target="历史需求")
    seeded_db.add(lead)
    seeded_db.flush()
    record_audit(seeded_db, action="LEAD_FOLLOWUP", entity_type="lead_followup", entity_id=lead.id, actor="pytest",
                 after={"note": "历史内容", "employee": "员工", "next_followup_date": None})
    profile = f"/api/wechat/customers/{customer.id}/latest-followup"
    assert seeded_client.get(profile, headers=headers).json()["note"] == "历史内容"
    record_audit(seeded_db, action="LEAD_UPDATE", entity_type="lead", entity_id=lead.lead_no, actor="pytest",
                 after={"customer_id": customer.id})
    assert seeded_client.get(profile, headers=headers).json() is None
    assert seeded_client.get(f"/api/leads/{lead.id}/followups", headers=headers).json()[0]["note"] == "历史内容"


def test_merged_lead_history_checks_source_and_lead_scope_and_marks_original_number(seeded_client, seeded_db, headers):
    employee, auth = _lead_employee(seeded_db, "customer.read", "lead.read", scope="SELF")
    source, middle, target = [create_customer(seeded_db, display_name=name, actor="pytest", owner_id=employee.id)
                              for name in ("最初客户", "中间档案", "最终档案")]
    lead = create_lead(seeded_db, customer_id=source.id, request_type="FIND_ACCOUNT",
                       target="合并记录", actor="pytest", owner_id=employee.id)
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    revision = seeded_client.get(url, headers=headers).json()["revision"]
    note = seeded_client.post(url + "/followups", headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"expected_revision": revision, "note": "合并前内容"}).json()
    for origin, destination in ((source, middle), (middle, target)):
        merge_customers(seeded_db, source_customer_id=origin.id, target_customer_id=destination.id,
                        reason="重复档案", actor="pytest")
    seeded_db.commit()
    profile = f"/api/wechat/customers/{target.id}"
    expected = {**note, "source_customer_no": source.customer_no}
    assert seeded_client.get(profile + "/latest-followup", headers=auth).json() == expected
    assert seeded_client.get(profile + "/followups", headers=auth).json()["items"] == [expected]
    source.owner_id = None
    seeded_db.commit()
    assert seeded_client.get(profile + "/latest-followup", headers=auth).json() is None
    source.owner_id = employee.id
    lead.owner_id = None
    seeded_db.commit()
    assert seeded_client.get(profile + "/followups", headers=auth).json()["total"] == 0


def test_concurrent_lead_claim_has_single_winner(concurrent_customer_factory):
    from app.core.security import CurrentUser
    from app.customers.leads.leads_writes import claim_lead

    factory = concurrent_customer_factory
    with factory() as db:
        customer = create_customer(db, display_name="认领并发", actor="pytest")
        lead_id = create_lead(db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="并发", actor="pytest").id
        accounts = [User(username=f"claim_{n}", display_name=f"跟进员工{n}", password_hash="unused",
                         role="ADMIN", is_active=True) for n in (1, 2)]
        db.add_all(accounts)
        db.flush()
        first, second = [CurrentUser.build(id=a.id, username=a.username, roles=["ADMIN"]) for a in accounts]
        winner_name = accounts[0].display_name
        db.commit()
    waiting = Event()

    def competitor():
        with factory() as db:
            waiting.set()
            with pytest.raises(Conflict) as conflict:
                claim_lead(db, lead_id, second)
            assert winner_name in str(conflict.value)

    with ThreadPoolExecutor(max_workers=1) as pool, factory() as db:
        claim_lead(db, lead_id, first)
        task = pool.submit(competitor)
        assert waiting.wait(5)
        with pytest.raises(FutureTimeout):
            task.result(timeout=0.15)
        db.commit()
        task.result(timeout=5)
    with factory() as db:
        assert db.get(CustomerLead, lead_id).followup_user_id == first.id
        assert len(db.scalars(select(AuditLog).where(AuditLog.action == "LEAD_CLAIM")).all()) == 1


def test_lead_by_number_matches_exact_original_record(seeded_client, seeded_db, headers):
    customer = create_customer(seeded_db, display_name="审计查单客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="原始需求", actor="pytest")
    seeded_db.commit()

    by_number = seeded_client.get(f"/api/leads/by-number/{lead.lead_no}", headers=headers)
    by_id = seeded_client.get(f"/api/leads/{lead.id}", headers=headers)
    assert by_number.status_code == 200
    assert by_number.json() == by_id.json()
    missing = seeded_client.get(f"/api/leads/by-number/{lead.lead_no[:-1]}", headers=headers)
    assert missing.status_code == 404


def test_customer_merge_conflicts_with_lead_reassignment_and_rechecks_on_retry(concurrent_customer_factory):
    """改绑尚未提交时合并须完整退回，重试只迁移仍属于来源客户的需求。"""
    from app.customers.leads.leads_writes import update_lead

    factory = concurrent_customer_factory
    with factory() as db:
        source, target, other = [create_customer(db, display_name=name, actor="pytest").id
                                 for name in ("来源客户", "合并目标", "另行改绑客户")]
        moving, staying = [create_lead(db, customer_id=source, request_type="FIND_ACCOUNT",
                                       target=name, actor="pytest").id for name in ("已改绑", "仍保留")]
        db.commit()

    with factory() as editing, factory() as merging:
        update_lead(editing, moving, customer_id=other, actor="pytest")
        # 生产使用 NOWAIT。即使回归为无条件覆盖，测试也不会永久等待另一连接。
        merging.connection().exec_driver_sql("SET LOCAL statement_timeout = '3s'")
        with pytest.raises(Conflict, match="需求"):
            merge_customers(merging, source_customer_id=source, target_customer_id=target, reason="重复", actor="pytest")
        merging.rollback()
        editing.commit()

    with factory() as db:
        assert db.get(Customer, source).status == "ACTIVE"
        assert db.get(CustomerLead, staying).customer_id == source
        assert db.scalar(select(AuditLog.id).where(AuditLog.action == "CUSTOMER_MERGE")) is None
        merge_customers(db, source_customer_id=source, target_customer_id=target, reason="重试", actor="pytest")
        db.commit()
        assert db.get(CustomerLead, moving).customer_id == other
        assert db.get(CustomerLead, staying).customer_id == target
        audit = db.scalars(select(AuditLog).where(AuditLog.action == "CUSTOMER_MERGE")).one()
        assert audit.after_json["migrated_leads"] == 1


def test_disabled_customer_blocks_conversion_until_restored(seeded_client, seeded_db, headers):
    lead, order = _lead_order_fixture(seeded_db)
    url = f"/api/leads/{lead.id}"
    for status in ("DISABLED", "ACTIVE"):
        set_customer_status(seeded_db, lead.customer_id, status, actor="pytest")
        seeded_db.commit()
        current = seeded_client.get(url, headers=headers).json()
        result = seeded_client.post(url + "/convert", headers=headers, json={
            "order_no": order.order_no, "expected_revision": current["revision"],
        })
        assert result.status_code == (422 if status == "DISABLED" else 200), result.text


def test_lead_changes_always_require_revision(seeded_client, seeded_db, headers):
    lead, order = _lead_order_fixture(seeded_db)
    url = f"/api/leads/{lead.id}"
    for method, suffix, body in [("PATCH", "", {"note": "修改"}), ("POST", "/close", {"reason": "结束"}),
                                 ("POST", "/convert", {"order_no": order.order_no})]:
        response = seeded_client.request(method, url + suffix, headers=headers, json=body)
        assert response.status_code == 422, response.text



def test_blacklist_correction_requires_admin_reason_and_audit(seeded_client, seeded_db, headers):
    lead, _ = _lead_order_fixture(seeded_db)
    old = lead.customer_id
    other = create_customer(seeded_db, display_name="更正目标", actor="pytest")
    set_customer_status(seeded_db, old, "DISABLED", actor="pytest")
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    for target in [None, other.id]:
        assert _write_lead(seeded_client, headers, url, {"customer_id": target}).status_code == 422
    _, auth = _lead_employee(seeded_db, "lead.read", "lead.update", "customer.read")
    body = {"customer_id": other.id, "correction_reason": "同名误选"}
    assert _write_lead(seeded_client, auth, url, body).status_code == 403
    saved = _write_lead(seeded_client, headers, url, body)
    assert saved.status_code == 200, saved.text
    log = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_id == lead.lead_no,
                           AuditLog.action == "LEAD_UPDATE").order_by(AuditLog.id.desc()))
    assert log.before_json["customer_id"] == old and log.after_json["customer_id"] == other.id
    assert log.after_json["correction_reason"] == "同名误选"


def test_customer_status_requires_current_revision(seeded_client, seeded_db, headers):
    lead, _ = _lead_order_fixture(seeded_db)
    url = f"/api/customers/{lead.customer_id}"
    original = seeded_client.get(url, headers=headers).json()["revision"]
    body = {"status": "DISABLED"}
    assert seeded_client.patch(url + "/status", headers=headers, json=body).status_code == 422
    body["expected_revision"] = original
    saved = seeded_client.patch(url + "/status", headers=headers, json=body)
    assert saved.status_code == 200, saved.text
    body["status"] = "ACTIVE"
    assert seeded_client.patch(url + "/status", headers=headers, json=body).status_code == 409
