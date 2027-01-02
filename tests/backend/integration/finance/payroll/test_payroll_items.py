"""PAYROLL-02 工资项目与奖扣。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from integration.finance.payroll.payroll_fixtures import _confirm_group


def test_finance_viewer_cannot_read_payroll(seeded_client, viewer_headers):
    assert seeded_client.get("/api/payroll/period?include_resources=true", headers=viewer_headers).status_code == 403
    response = seeded_client.get("/api/payroll/periods/2026-11-16", headers=viewer_headers)
    assert response.status_code == 403


def test_payday_configuration_survives_reload(seeded_client, headers):
    result = seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 10})
    assert result.status_code == 200, result.text
    loaded = seeded_client.get("/api/payroll/settings", headers=headers)
    assert loaded.json()["payday"] == 10
    period = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    assert period["summary"] == {
        "payable": "0.00", "paid": "0.00", "remaining": "0.00",
        "payday": 10, "is_historical": True, "payment_due": False,
    }
    invalid = seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 32})
    assert invalid.status_code == 422


def test_project_configuration_and_draft_item_removal(seeded_client, headers):
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "业绩奖金", "kind": "BONUS"}).json()
    added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project["id"], "amount": "120.00", "note": "奖金"})
    assert added.status_code == 201, added.text
    project_edit = seeded_client.patch(f"/api/payroll/projects/{project['id']}", headers={**headers, "Idempotency-Key": str(uuid4())},
                                       json={"name": "业绩奖励", "active": False})
    assert project_edit.status_code == 200, project_edit.text
    month = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    employee = next(row for row in month["items"] if row["user_id"] == 1)
    assert employee["items"][0]["name"] == "业绩奖金"
    assert Decimal(employee["bonus"]) == Decimal("120.00")
    removed = seeded_client.delete(f"/api/payroll/items/{added.json()['id']}", headers=headers)
    assert removed.status_code == 204, removed.text
    month = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert month["items"] == []
    assert month["summary"]["payment_due"] is False
    assert seeded_client.get("/api/payroll/periods/2026-11-16/employees/1", headers=headers).status_code == 404
    entry = seeded_client.get("/api/payroll/period?on=2026-11-20&include_resources=true", headers=headers).json()
    assert entry["salary"]["items"] == []
    assert entry["salary"]["summary"]["payment_due"] is False


def test_payroll_item_retry_does_not_duplicate_bonus(seeded_client, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    url = "/api/payroll/periods/2026-10-16/employees/1/items"
    draft_headers = {**headers, "Idempotency-Key": "payroll-bonus-retry"}
    payload = {"project_id": project["id"], "amount": "120.00"}
    assert seeded_client.post(url, headers=headers, json=payload).status_code == 422
    first = seeded_client.post(url, headers=draft_headers, json=payload)
    retry = seeded_client.post(url, headers=draft_headers, json=payload)
    assert first.status_code == 201 and retry.status_code == 201
    assert retry.json() == first.json()
    conflict = seeded_client.post(url, headers=draft_headers, json={**payload, "amount": "130.00"})
    assert conflict.status_code == 409
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert Decimal(employee["bonus"]) == Decimal("120.00")
    assert seeded_client.delete(f"/api/payroll/items/{first.json()['id']}", headers=headers).status_code == 204
    assert seeded_client.post(url, headers=draft_headers, json=payload).status_code == 409
    fresh = seeded_client.post(url, headers={**headers, "Idempotency-Key": "new-bonus-draft"}, json=payload)
    assert fresh.status_code == 201 and fresh.json()["id"] != first.json()["id"]


def test_first_day_period_draft_item_can_be_removed(seeded_client, seeded_db, headers):
    from app.domain.payroll import PayrollPeriodPolicy
    seeded_db.add(PayrollPeriodPolicy(effective_from=date(1, 1, 1), start_day=1,
                                      created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    item = seeded_client.post("/api/payroll/periods/2026-11-01/employees/1/items",
                              headers={**headers, "Idempotency-Key": "first-day-item"},
                              json={"project_id": project["id"], "amount": "120"})
    assert item.status_code == 201, item.text
    result = seeded_client.delete(f"/api/payroll/items/{item.json()['id']}", headers=headers)
    assert result.status_code == 204, result.text


def test_unconfigured_order_blocks_payment(seeded_client, seeded_db, headers):
    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-unconfigured", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                       json={"project_id": project["id"], "amount": "100"})
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    issues = view["unidentified_pending_orders"] + [issue for row in view["items"] for issue in row["pending_orders"]]
    assert any(issue["order_id"] == order.id for issue in issues), view
    payment = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                 headers={**headers, "Idempotency-Key": "pending-order"},
                                 json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-11-16/employees/1', headers=headers).json()["revision"],
                                       "pool_id": 1, "occurred_on": "2026-12-01", "amount": "100"})
    assert payment.status_code == 422


def test_payroll_period_alias_retries_use_one_item_and_payment(seeded_client, seeded_db, headers):
    """同一期次不同日期写法重试时，奖金和工资发放只入账一次，确认接口返回同一笔付款。"""
    from app.finance.overview.balances import pool_balance

    root = "/api/payroll/periods/2026-11-16/employees/1"
    compact = root.replace("2026-11-16", "20261116")
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "跨期奖金", "kind": "BONUS"}).json()
    item_headers = {**headers, "Idempotency-Key": uuid4().hex}
    item = {"project_id": project["id"], "amount": "100"}
    first = seeded_client.post(root + "/items", headers=item_headers, json=item)
    assert first.status_code == 201, first.text
    retry = seeded_client.post(compact + "/items", headers=item_headers, json=item)
    assert retry.status_code == 201 and retry.json() == first.json()
    revision = seeded_client.get(root, headers=headers).json()["revision"]
    assert seeded_client.get(compact, headers=headers).json()["revision"] == revision
    week = root.replace("2026-11-16", "2026-W47-1")
    assert seeded_client.post(week + "/items", headers=item_headers, json=item).json() == first.json()

    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    before = pool_balance(seeded_db, 1)["available"]
    pay_headers = {**headers, "Idempotency-Key": uuid4().hex}
    payment = {"expected_revision": seeded_client.get(root, headers=headers).json()["revision"], "pool_id": 1, "amount": "30", "occurred_on": date.today().isoformat()}
    saved = seeded_client.post(compact + "/payments", headers=pay_headers, json=payment)
    assert saved.status_code == 201, saved.text
    seeded_db.commit()
    confirmed = seeded_client.post(root + "/payments/confirmation", headers=pay_headers, json=payment)
    assert confirmed.status_code == 200 and confirmed.json() == saved.json()
    repeated = seeded_client.post(root + "/payments", headers=pay_headers, json=payment)
    assert repeated.status_code == 201 and repeated.json() == saved.json()
    assert pool_balance(seeded_db, 1)["available"] == before - 30
    row = seeded_client.get(root, headers=headers).json()
    assert Decimal(row["remaining"]) == 70 and len(row["payments"]) == 1


def test_payroll_retry_recognizes_existing_compact_period_receipt(seeded_client, seeded_db, headers):
    """旧版紧凑日期付款回执仍可核单，重试不可再次扣减资金余额。"""
    from sqlalchemy import select
    from app.domain.foundation import IdempotencyRecord
    from app.finance.overview.balances import pool_balance

    root = "/api/payroll/periods/2026-11-16/employees/1"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "历史奖金", "kind": "BONUS"}).json()
    added = seeded_client.post(root + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201, added.text
    key = uuid4().hex
    auth = {**headers, "Idempotency-Key": key}
    data = {"pool_id": 1, "amount": "20", "occurred_on": date.today().isoformat()}
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    data["expected_revision"] = seeded_client.get(root, headers=headers).json()["revision"]
    first = seeded_client.post(root + "/payments", headers=auth, json=data)
    assert first.status_code == 201, first.text
    receipt = seeded_db.scalar(select(IdempotencyRecord).where(IdempotencyRecord.key == key))
    receipt.scope = "payroll/20261116/1"
    seeded_db.commit()
    balance = pool_balance(seeded_db, 1)["available"]
    confirmation = seeded_client.post(root + "/payments/confirmation", headers=auth, json=data)
    retry = seeded_client.post(root + "/payments", headers=auth, json=data)
    assert pool_balance(seeded_db, 1)["available"] == balance
    assert confirmation.json() == retry.json() == first.json()
