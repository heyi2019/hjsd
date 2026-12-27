"""PARTY-01 CUS-02 客户需求池契约测试。"""
from __future__ import annotations

from datetime import datetime
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.customers.profiles.customer_ops.writes import create_customer
from app.customers.leads.leads_writes import create_lead
from app.customers.profiles.customer_merge import merge_customers
from app.domain.foundation import AuditLog
from app.domain.parties import CustomerLead
from app.domain.users import User
from .lead_helpers import lead_employee, write_lead

pytestmark = pytest.mark.db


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
    response = write_lead(seeded_client, headers, f"/api/leads/{due}", {"followup_user_id": None, "next_followup_date": None})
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
    _, auth = lead_employee(seeded_db, "lead.read", "lead.update")
    customer = create_customer(seeded_db, display_name="认领前客户", actor="pytest")
    other = create_customer(seeded_db, display_name="改绑后客户", actor="pytest")
    lead = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT", target="原意向", actor="pytest")
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    listed = seeded_client.get("/api/leads/page?todo=UNASSIGNED", headers=auth).json()["items"][0]
    changed = write_lead(seeded_client, headers, url, {"customer_id": other.id, "target": "新意向"}).json()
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
    employee, auth = lead_employee(seeded_db, "customer.read", "lead.read", scope="SELF")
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


def test_legacy_followups_track_customer_at_each_merge(seeded_client, seeded_db, headers):
    """旧跟进按登记前的合并还原客户，后续合并和换绑不改写归属。"""
    from app.shared.audit import record_audit

    employee, auth = lead_employee(seeded_db, "customer.read", "lead.read", scope="SELF")
    first, middle, last, other = [
        create_customer(seeded_db, display_name=name, actor="pytest", owner_id=employee.id)
        for name in ("原档案", "一次合并", "二次合并", "换绑客户")
    ]
    lead = create_lead(seeded_db, customer_id=first.id, request_type="FIND_ACCOUNT",
                       target="合并后跟进", actor="pytest", owner_id=employee.id)
    for origin, destination in ((first, middle), (middle, last)):
        merge_customers(seeded_db, source_customer_id=origin.id, target_customer_id=destination.id,
                        reason="重复档案", actor="pytest")
        record_audit(seeded_db, action="LEAD_FOLLOWUP", entity_type="lead_followup", entity_id=lead.id,
                     actor="pytest", after={"note": destination.display_name, "employee": "员工",
                                            "next_followup_date": None})
    seeded_db.commit()
    url = f"/api/leads/{lead.id}"
    changed = write_lead(seeded_client, headers, url, {"customer_id": other.id})
    assert changed.status_code == 200, changed.text
    for customer, notes in ((first, []), (middle, ["一次合并"]), (last, ["二次合并"]), (other, [])):
        history = seeded_client.get(url + "/followups", params={"customer_id": customer.id}, headers=headers)
        assert [row["note"] for row in history.json()] == notes

    first.owner_id = None
    seeded_db.commit()
    hidden = seeded_client.get(url + "/followups", params={"customer_id": first.id}, headers=auth)
    assert hidden.status_code == 404
    profile = seeded_client.get(f"/api/wechat/customers/{last.id}/followups", headers=auth).json()
    assert [row["note"] for row in profile["items"]] == ["二次合并", "一次合并"]
    assert profile["items"][1]["source_customer_no"] == middle.customer_no


def test_lead_assignment_requires_integer_employee_id(seeded_client, seeded_db, headers):
    """新建和编辑需求时，布尔值不能把待办分派给编号 1 的员工。"""
    customer = create_customer(seeded_db, display_name="分派校验", actor="pytest")
    payload = {"customer_id": customer.id, "request_type": "FIND_ACCOUNT", "target": "分派校验"}
    url = "/api/leads"
    invalid_fields = [
        {"followup_user_id": True}, {"followup_user_id": 1.0}, {"followup_user_id": 2147483648},
        {"followup_user_id": "1"}, {"owner_id": True}, {"operator_user_ids": [True]},
    ]
    for fields in invalid_fields:
        response = seeded_client.post(url, headers=headers, json={**payload, **fields})
        assert response.status_code == 422, response.text
    assert seeded_db.scalar(select(CustomerLead.id)) is None
    created = seeded_client.post(url, headers=headers, json=payload).json()
    path = f"{url}/{created['id']}"
    for fields in invalid_fields:
        response = seeded_client.patch(path, headers=headers, json={"expected_revision": created["revision"], **fields})
        assert response.status_code == 422, response.text
    for action, extra in (("close", {"reason": "取消需求"}), ("convert", {"order_no": "HS0001"})):
        response = seeded_client.post(f"{path}/{action}", headers=headers, json={
            "expected_revision": created["revision"], "operator_user_ids": [True], **extra,
        })
        assert response.status_code == 422, response.text
    assert seeded_client.get(path, headers=headers).json()["revision"] == created["revision"]
    assert write_lead(seeded_client, headers, path, {"followup_user_id": 1}).status_code == 200
