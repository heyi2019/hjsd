"""API-01 催收跟进、承诺回款、失约提醒和重新约期。"""

from __future__ import annotations

from datetime import timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.installments.repayments.pay import pay as inst_pay
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import InstallmentSchedule
from integration.shared.installment_service_data import _account, _buy, _contract, _order


def test_collection_followup_history_promise_and_reminder(seeded_client, seeded_db, headers, monkeypatch):
    from app.core.time import now_second
    from app.workbench.notifications import installments as reminders

    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"
    due = seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id))
    now = now_second()
    payload = {"result": "承诺还款", "note": "已电话确认", "previous_id": None,
               "promised_on": now.date().isoformat(), "promised_amount": "80.10",
               "next_at": (now + timedelta(hours=1)).isoformat()}

    def save(key, **changes):
        return seeded_client.post(path, json={**payload, **changes}, headers={**headers, "Idempotency-Key": key})

    def notifications():
        sync = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert sync.status_code == 200, sync.text
        inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers)
        assert inbox.status_code == 200, inbox.text
        return [item for item in inbox.json()["items"] if item["notification_type"] == "INSTALLMENT_FOLLOWUP"]

    assert save("excess-promise", promised_amount="100.01").status_code == 422
    assert save("past-followup", next_at=now.isoformat()).status_code == 422
    first = save("first-followup")
    assert first.status_code == 201, first.text
    assert first.json()["employee"] and first.json()["promised_amount"] == "80.10"
    from app.core.security import CurrentUser
    from app.domain.foundation import AuditLog
    from app.settings.audit.visibility import visible_audit

    audit_query = select(AuditLog).where(AuditLog.id == first.json()["id"])
    outsider = CurrentUser(id=999, username="other", permissions=frozenset({"order.read", "installment.read"}))
    assert seeded_db.scalar(visible_audit(seeded_db, audit_query, outsider)) is None
    assert save("first-followup").json() == first.json()
    assert save("stale-followup").status_code == 409
    assert not notifications()
    monkeypatch.setattr(reminders, "now_second", lambda: now + timedelta(hours=2))
    current = notifications()
    assert len(current) == len(notifications()) == 1
    assert current[0]["contract_no"] == contract.inst_no
    assert not current[0]["completed_label"]
    assert seeded_client.get("/api/notifications/todo-counts", headers=headers).json()["contract"] == 1
    tasks = seeded_client.get("/api/notifications/inbox?category=todo&todo_group=contract", headers=headers).json()
    assert tasks["items"][0]["id"] == current[0]["id"]
    for invalid in (str(first.json()["id"]), float(first.json()["id"]), True, 0, -1, 2147483648):
        rejected = save("second-followup", previous_id=invalid, result="未接通",
                        promised_amount=None, promised_on=None, next_at=None)
        assert rejected.status_code == 422 and "previous_id" in rejected.text, rejected.text
    assert seeded_client.get(path, headers=headers).json() == [first.json()]
    assert len(notifications()) == 1
    second = save("second-followup", previous_id=first.json()["id"], result="未接通",
                  promised_amount=None, promised_on=None, next_at=None)
    assert second.status_code == 201
    history, = notifications()
    assert history["id"] == current[0]["id"] and history["completed_label"] == "已处理"
    todo = seeded_client.get("/api/notifications/inbox?category=todo", headers=headers).json()["items"]
    assert all(row["id"] != history["id"] for row in todo)
    assert seeded_client.get(path, headers=headers).json() == [second.json(), first.json()]
    seeded_db.refresh(contract)
    assert contract.paid_amount == 0
    assert seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id)) == due
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.order_id == contract.order_id))


def test_promise_fifo_deadline_and_single_missed_reminder(seeded_client, seeded_db, headers, monkeypatch):
    from app.business.installments.repayments import pay as payments
    from app.business.installments.collections import registration
    from app.core.time import now_second
    from app.workbench.notifications import installments as reminders

    now = now_second()
    contract = _contract(seeded_db, _order(seeded_db).id, down_payment="0", periods=1, per_period="300")
    path = f"/api/installments/{contract.id}/followups"

    def pay(amount, day):
        inst_pay(seeded_db, contract.id, amount=Decimal(amount), paid_on=day, period_no=1, actor="pytest", pool_id=2)
        seeded_db.commit()

    def promise(key, amount, previous=None):
        result = seeded_client.post(path, headers={**headers, "Idempotency-Key": key}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": now.date().isoformat(),
            "previous_id": previous, "note": "客户电话确认",
        })
        assert result.status_code == 201, result.text
        assert result.json()["fulfillment"]["status"] == "待履约"
        return result.json()["id"]

    def states():
        response = seeded_client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        return {row["id"]: row["fulfillment"] for row in response.json()}

    def inbox(*, resolved=0):
        sync = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert sync.status_code == 200, sync.text
        assert sync.json().get("resolved", 0) == resolved, sync.text
        messages = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers)
        assert messages.status_code == 200, messages.text
        return [item for item in messages.json()["items"] if item["notification_type"] == "INSTALLMENT_MISSED"]

    pay("10", now.date())
    first = promise("promise-1", "80.10")
    pay("20", now.date())
    assert states()[first]["paid"] == "20.00"
    second = promise("promise-2", "60", first)
    pay("70.20", now.date())
    current = states()
    assert current[first] == {"status": "已履约", "paid": "80.10", "remaining": "0.00", "late": False}
    assert current[second] == {"status": "部分履约", "paid": "10.10", "remaining": "49.90", "late": False}
    assert not inbox()
    tomorrow = now + timedelta(days=1)
    monkeypatch.setattr(registration, "now_second", lambda: tomorrow)
    monkeypatch.setattr(reminders, "now_second", lambda: tomorrow)
    monkeypatch.setattr(payments, "now_second", lambda: tomorrow)
    assert states()[second]["status"] == "已失约"
    assert len(inbox()) == len(inbox()) == 1
    assert "49.90" in inbox()[0]["message"]
    pay("49.90", tomorrow.date())
    assert states()[second] == {"status": "已履约", "paid": "60.00", "remaining": "0.00", "late": True}
    assert inbox(resolved=1)[0]["read_at"] is not None
    assert inbox()[0]["read_at"] is not None


def test_collection_promises_do_not_exceed_outstanding_balance(seeded_client, seeded_db, headers):
    from app.core.time import now_second

    today = now_second().date()
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "promise-balance").id)
    _buy(seeded_db, order.id, "70")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"

    def promise(key, amount, previous=None):
        return seeded_client.post(path, headers={**headers, "Idempotency-Key": key}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": today.isoformat(),
            "previous_id": previous, "note": "核对多笔承诺",
        })

    first = promise("first-promise", "80.10")
    assert first.status_code == 201, first.text
    previous = first.json()["id"]
    assert promise("duplicate-balance", "80.10", previous).status_code == 422
    inst_pay(seeded_db, contract.id, amount=Decimal("30.10"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    assert promise("one-cent-over", "19.91", previous).status_code == 422
    second = promise("exact-balance", "19.90", previous)
    assert second.status_code == 201, second.text
    inst_pay(seeded_db, contract.id, amount=Decimal("69.90"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    rows = seeded_client.get(path, headers=headers).json()
    assert len(rows) == 2
    assert [row["fulfillment"]["status"] for row in rows] == ["已履约", "已履约"]
    assert [row["fulfillment"]["paid"] for row in rows] == ["19.90", "80.10"]


def test_followup_missed_amount_uses_all_collectors_but_notifies_only_author(seeded_db):
    """多人承诺共用回款，失约提醒仅返回本人记录，合约与承诺一次读取。"""
    from integration.shared.query_counts import count_selects
    from app.business.installments.collections.promises import missed_promises
    from app.business.installments.schemas.followups import FollowupIn
    from app.business.installments.collections.registration import add_followup
    from app.core.security import CurrentUser
    from app.core.time import now_second

    today = now_second().date()
    tomorrow = today + timedelta(days=1)
    contract = _contract(seeded_db, _order(seeded_db, owner_id=1).id, down_payment="0", periods=1, per_period="100")
    users = [CurrentUser(id=i, username=f"collector-{i}", owner_scope="ALL",
                         permissions=frozenset({"installment.read", "installment.pay"})) for i in (1, 2)]
    previous = None
    for user, amount in zip(users, ("60", "40"), strict=True):
        payload = FollowupIn(result="承诺还款", note="分次还清", promised_amount=Decimal(amount),
                             promised_on=today, previous_id=previous)
        previous = add_followup(contract.id, payload, seeded_db, user, f"follow-{user.id}")["id"]
    inst_pay(seeded_db, contract.id, amount=Decimal("70"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    assert not missed_promises(seeded_db, users[0], tomorrow)
    with count_selects(seeded_db) as queries:
        (row, _, state), = missed_promises(seeded_db, users[1], tomorrow)
    # 合约及承诺、回款和减免审计、有效流水各一次。
    assert queries.total() == 3
    assert row.id == previous
    assert state["remaining"] == Decimal("30.00")
    assert not missed_promises(seeded_db, CurrentUser(id=2, username="collector-2", owner_scope="SELF"), tomorrow)
    inst_pay(seeded_db, contract.id, amount=Decimal("30"), paid_on=today, period_no=1, actor="pytest", pool_id=2)
    seeded_db.commit()
    assert not missed_promises(seeded_db, users[1], tomorrow)


def test_missed_promises_batch_deduplicates_contracts_and_keeps_future_priority(seeded_db):
    """同人多次承诺不重复抵扣，未到期的在先承诺优先收款，不串合约。"""
    from app.business.installments.collections.promises import missed_promises
    from app.business.installments.schemas.followups import FollowupIn
    from app.business.installments.collections.registration import add_followup
    from app.core.security import CurrentUser
    from app.core.time import now_second
    from integration.shared.query_counts import count_selects

    today = now_second().date()
    user = CurrentUser(id=1, username="collector-1", owner_scope="ALL",
                       permissions=frozenset({"installment.read", "installment.pay"}))
    expected = {}
    for paid in (25, 60):
        item = _contract(seeded_db, _order(seeded_db, owner_id=1).id, down_payment="0", periods=1, per_period="100")
        previous = None
        for index, (amount, days) in enumerate([(30, 2), (20, 0), (50, 0)]):
            data = FollowupIn(result="承诺还款", note="分次还款", promised_amount=Decimal(amount),
                              promised_on=today + timedelta(days=days), previous_id=previous)
            previous = add_followup(item.id, data, seeded_db, user, f"batch-{item.id}-{index}")["id"]
            if index == 1 and paid == 25:
                expected[previous] = (item.inst_no, Decimal("20"))
            if index == 2:
                expected[previous] = (item.inst_no, Decimal("50" if paid == 25 else "40"))
        inst_pay(seeded_db, item.id, amount=Decimal(paid), paid_on=today, actor="pytest", pool_id=2)
    seeded_db.commit()
    seeded_db.expunge_all()
    with count_selects(seeded_db) as queries:
        missed = missed_promises(seeded_db, user, today + timedelta(days=1))
        assert len(missed) == len(expected)
        assert {row.id: (item.inst_no, state["remaining"]) for row, item, state in missed} == expected
    assert queries.total() == 3
    with count_selects(seeded_db) as empty:
        assert not missed_promises(seeded_db, user, today)
    assert empty.total() == 1


@pytest.mark.parametrize(("action", "expected"), [("partial", "60.00"), ("full", "0.00"), ("cancel", "0.00")])
def test_collectible_promises_follow_waiver_and_cancellation(seeded_db, seeded_client, headers, monkeypatch, action, expected):
    from app.core.time import now_second
    from app.business.installments.repayments.waive import waive_schedule
    from app.business.installments.dispositions.cancel import cancel_installment
    from app.business.installments.collections import registration
    from app.workbench.notifications import installments as reminders

    now = now_second()
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "promise-lifecycle").id)
    _buy(seeded_db, order.id, "70")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"
    previous = None
    for i, amount in enumerate(("50.00", "50.00")):
        response = seeded_client.post(path, headers={**headers, "Idempotency-Key": f"lifecycle-{i}"}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": now.date().isoformat(),
            "previous_id": previous, "note": "分次承诺",
        })
        assert response.status_code == 201, response.text
        previous = response.json()["id"]
    if action == "cancel":
        cancel_installment(seeded_db, contract.id, cancelled_on=now.date(), actor="pytest", reason="取消",
                           refund_amount=Decimal(0), refund_pool_id=None)
    else:
        waive_schedule(seeded_db, contract.id, period_no=1, amount=Decimal(40 if action == "partial" else 100),
                       waived_on=now.date(), actor="pytest", reason="减免")
    seeded_db.commit()
    tomorrow = now + timedelta(days=1)
    monkeypatch.setattr(registration, "now_second", lambda: tomorrow)
    monkeypatch.setattr(reminders, "now_second", lambda: tomorrow)
    rows = seeded_client.get(path, headers=headers).json()
    assert [row["promised_amount"] for row in rows] == ["50.00", "50.00"]
    states = [row["fulfillment"] for row in rows]
    assert all(state["paid"] == "0.00" for state in states)
    assert sum(Decimal(state["remaining"]) for state in states) == Decimal(expected)
    assert [state["remaining"] for state in states] == (["10.00", "50.00"] if action == "partial" else ["0.00"] * 2)
    assert all(state["status"] == ("已失约" if action == "partial" else "无需催收") for state in states)
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
    items = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    messages = [item["message"] for item in items if item["notification_type"] == "INSTALLMENT_MISSED"]
    assert sorted(text.split("尚欠 ")[-1] for text in messages) == (["10.00", "50.00"] if action == "partial" else [])


def test_reschedule_only_missed_balance_and_preserve_payment_order(seeded_client, seeded_db, headers, monkeypatch):
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.repayments import pay as payments
    from app.business.installments.collections import registration
    from app.workbench.notifications import installments as reminders

    now = now_second()
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "promise-reschedule").id)
    _buy(seeded_db, order.id, "70")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1, per_period="100")
    path = f"/api/installments/{contract.id}/followups"
    due = seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id))

    def advance(days):
        moment = now + timedelta(days=days)
        for module in (audit, registration, reminders, payments):
            monkeypatch.setattr(module, "now_second", lambda: moment)
        return moment.date()

    def save(key, day, amount, previous, source=None):
        return seeded_client.post(path, headers={**headers, "Idempotency-Key": key}, json={
            "result": "承诺还款", "promised_amount": amount, "promised_on": day.isoformat(),
            "previous_id": previous, "rescheduled_from": source, "note": "电话确认新日期",
        })

    def pay(amount, day):
        inst_pay(seeded_db, contract.id, amount=Decimal(amount), paid_on=day, period_no=1, actor="pytest", pool_id=2)
        seeded_db.commit()

    def unread():
        result = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert result.status_code == 200, result.text
        rows = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        return [row["entity_id"] for row in rows if row["notification_type"] == "INSTALLMENT_MISSED" and not row["read_at"]]

    today = advance(0)
    first = save("original", today, "80", None).json()["id"]
    other = save("other", today + timedelta(days=7), "20", first).json()["id"]
    assert save("not-yet", today, "80", other, first).status_code == 409
    pay("30", today)
    tomorrow = advance(1)
    assert unread() == [str(first)]
    assert save("foreign", tomorrow, "50", other, 99999999).status_code == 409
    pay("10", tomorrow)
    assert save("old-amount", tomorrow, "50", other, first).status_code == 409
    assert save("partial", tomorrow, "39.99", other, first).status_code == 409
    for invalid in (str(first), float(first), True, 0, -1, 2147483648):
        rejected = save("renew", tomorrow, "40", other, invalid)
        assert rejected.status_code == 422 and "rescheduled_from" in rejected.text, rejected.text
    assert unread() == [str(first)]
    renewed = save("renew", tomorrow, "40", other, first)
    assert renewed.status_code == 201, renewed.text
    assert save("renew", tomorrow, "40", other, first).json() == renewed.json()
    second = renewed.json()["id"]
    assert save("stale", tomorrow, "40", other, first).status_code == 409
    assert save("duplicate", tomorrow, "40", second, first).status_code == 409
    assert not unread()
    pay("25", tomorrow)
    later = advance(2)
    assert unread() == [str(second)]
    third = save("renew-again", later, "35", second, second)
    assert third.status_code == 201, third.text
    assert not unread()
    pay("35", later)
    rows = seeded_client.get(path, headers=headers).json()
    assert [row["rescheduled_from"] for row in rows] == [second, first, None, None]
    assert [row["fulfillment"]["status"] for row in rows] == ["已履约", "已重新约期", "已履约", "已重新约期"]
    assert [row["fulfillment"]["paid"] for row in rows] == ["35.00", "5.00", "20.00", "40.00"]
    assert all(row["fulfillment"]["remaining"] == "0.00" for row in rows)
    assert seeded_db.scalar(select(InstallmentSchedule.due_on).where(InstallmentSchedule.installment_id == contract.id)) == due


@pytest.mark.parametrize("sync_before_confirmation", [False, True])
def test_default_collection_through_reschedule_payment_confirmation_and_delivery(
    seeded_db, seeded_client, headers, monkeypatch, sync_before_confirmation,
):
    from uuid import uuid4
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.collections import registration
    from app.workbench.notifications import installments as reminders

    # 同日重新约期后推进三分钟，避免夜间运行意外跨入下一履约日。
    now = now_second().replace(hour=12, minute=0, second=0)
    for module in (registration, reminders):
        monkeypatch.setattr(module, "now_second", lambda: now)
    yesterday = now - timedelta(days=1)
    order = _order(seeded_db, order_type="HS", account_id=_account(seeded_db, "default-collection").id)
    _buy(seeded_db, order.id, "70")
    item = _contract(seeded_db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=yesterday.date() - timedelta(days=3))
    seeded_db.commit()
    path = f"/api/installments/{item.id}/"

    def post(action, **data):
        return seeded_client.post(path + action, headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)

    def listing(status=None):
        params = {"order_id": item.order_id}
        if status:
            params["status"] = status
        return seeded_client.get("/api/installments", headers=headers, params=params).json()["items"]

    def followups():
        return seeded_client.get(path + "followups", headers=headers).json()

    def unread():
        assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
        rows = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        return {row["notification_type"] for row in rows if not row["read_at"]}

    def assert_closed_followups():
        # 跟进历史保留原阅读状态，已完成的跟进从待办移除。
        assert unread() == {"INSTALLMENT_FOLLOWUP"}
        rows = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        history = [row for row in rows if row["notification_type"] == "INSTALLMENT_FOLLOWUP"]
        assert len(history) == 2
        assert all(row["completed_label"] == "已处理" for row in history)
        todo = seeded_client.get("/api/notifications/inbox?category=todo", headers=headers).json()["items"]
        assert not any(row["notification_type"] == "INSTALLMENT_FOLLOWUP" for row in todo)

    with monkeypatch.context() as clock:
        for module in (audit, registration):
            clock.setattr(module, "now_second", lambda: yesterday)
        first = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                     promised_amount="100", previous_id=None, note="电话约定",
                     next_at=(yesterday + timedelta(hours=1)).isoformat())
        assert first.status_code == 201, first.text
    assert post("default", reason="逾期失约").status_code == 200
    assert unread() == {"INSTALLMENT_MISSED", "INSTALLMENT_FOLLOWUP", "INSTALLMENT_OVERDUE"}
    today = now.date().isoformat()
    assert post("payments", paid_on=today, pool_id=1, amount="40").status_code == 200
    sync = seeded_client.post("/api/notifications/sync-reminders", headers=headers).json()
    assert sync == {"created": 0, "updated": 2}
    inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    messages = {n["notification_type"]: n["message"] for n in inbox}
    assert messages["INSTALLMENT_MISSED"].endswith("尚欠 60.00")
    assert messages["INSTALLMENT_OVERDUE"].endswith("待还 60.00")
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).json() == {"created": 0}
    row, = listing("OVERDUE")
    assert row["display_status"] == "DEFAULTED" and set(row["available_actions"]) == {"pay", "recover"}
    assert not listing("ACTIVE")
    assert row["next_payment"]["is_overdue"] and row["next_payment"]["remaining_amount"] == "60.00"
    assert row["overdue_remaining"] == "60.00"
    assert followups()[0]["fulfillment"] == {"status": "已失约", "paid": "40.00", "remaining": "60.00", "late": False}
    source = first.json()["id"]
    renewed = post("followups", result="承诺还款", promised_on=today, promised_amount="60",
                   previous_id=source, rescheduled_from=source, note="追偿重新约期",
                   next_at=(now + timedelta(minutes=2)).isoformat())
    assert renewed.status_code == 201, renewed.text
    monkeypatch.setattr(reminders, "now_second", lambda: now + timedelta(minutes=3))
    assert unread() == {"INSTALLMENT_FOLLOWUP", "INSTALLMENT_OVERDUE"}
    assert post("payments", paid_on=today, pool_id=1, amount="60").status_code == 200
    if sync_before_confirmation:
        assert_closed_followups()
    row, = listing("DEFAULTED")
    assert row["available_actions"] == ["settle_early"] and row["next_payment"] is None
    assert not listing("OVERDUE")
    assert followups()[0]["fulfillment"]["status"] == "已履约"
    assert post("followups", result="已联系", previous_id=renewed.json()["id"], note="已收齐").status_code == 409
    assert post("settle-early", paid_on=today, confirm_recovery=True).status_code == 200
    assert "deliver" in listing()[0]["available_actions"]
    assert post("deliver", delivered_on=today, note="已换绑").status_code == 200
    assert listing()[0]["status"] == "DELIVERED"
    assert_closed_followups()
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.source_id == item.inst_no)).all()
    assert len(flows) == 2 and sum(flow.amount for flow in flows) == Decimal("100")


def test_followup_reminders_are_personal_but_history_is_shared(seeded_db):
    from app.business.installments.collections.followups import active_followups
    from app.business.installments.schemas.followups import FollowupIn
    from app.business.installments.collections.registration import add_followup, history
    from app.core.security import CurrentUser
    from app.core.time import now_second

    db = seeded_db
    item = _contract(db, _order(db, owner_id=1).id, down_payment="0", periods=1, per_period="100")
    a, b = [CurrentUser(id=i, username=f"collector-{i}", owner_scope="ALL",
                        permissions=frozenset({"installment.read", "installment.pay", "notification.read"}))
            for i in (1, 2)]
    later = now_second() + timedelta(days=1)

    def add(user, previous, when):
        data = FollowupIn(result="已联系", note="电话沟通", previous_id=previous, next_at=when)
        return add_followup(item.id, data, db, user, f"personal-{user.id}-{previous}")["id"]

    def pending(user):
        return [row.id for row, _ in db.execute(active_followups(db, user))]

    first = add(a, None, later)
    second = add(b, first, None)
    assert pending(a) == [first] and pending(b) == []
    third = add(b, second, later)
    assert pending(a) == [first] and pending(b) == [third]
    assert [(row.id, row.is_mine) for row in history(item.id, db, a)] == [(third, False), (second, False), (first, True)]
    add(a, third, None)
    assert pending(a) == [] and pending(b) == [third]


@pytest.mark.parametrize(("waivers", "backfill"), [(("30",), None), (("20", "10"), None), ((), "30"), (("10",), "20")])
def test_reschedule_preserves_waiver_limits_and_receipt_order(seeded_db, seeded_client, headers, monkeypatch, waivers, backfill):
    from uuid import uuid4
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.collections import registration

    db = seeded_db
    now = now_second()
    yesterday = now - timedelta(days=1)
    item = _contract(db, _order(db).id, down_payment="0", periods=1, per_period="100",
                     first_due_on=now.date() - timedelta(days=4))
    db.commit()
    path = f"/api/installments/{item.id}/"

    def post(action, **values):
        result = seeded_client.post(path + action, headers={**headers, "Idempotency-Key": uuid4().hex}, json=values)
        assert result.status_code in (200, 201), result.text
        return result.json()

    def states():
        return [row["fulfillment"] for row in seeded_client.get(path + "followups", headers=headers).json()]

    with monkeypatch.context() as clock:
        for module in (audit, registration):
            clock.setattr(module, "now_second", lambda: yesterday)
        first = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                     promised_amount="60", previous_id=None, note="第一笔")
        other = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                     promised_amount="40", previous_id=first["id"], note="第二笔")
    today = now.date().isoformat()
    for amount in waivers:
        post("schedules/1/waive", amount=amount, waived_on=today, reason="协商减免")
    if backfill:
        post("payments", amount=backfill, paid_on=(yesterday.date() - timedelta(days=1)).isoformat(), pool_id=1)
        assert all(s["paid"] == "0.00" for s in states())
    assert [s["remaining"] for s in states()] == ["10.00", "60.00"]
    renewed = post("followups", result="承诺还款", promised_on=today, promised_amount="60",
                   previous_id=other["id"], rescheduled_from=first["id"], note="重新约期")
    current = states()
    assert current[0] == renewed["fulfillment"]
    assert [s["remaining"] for s in current] == ["60.00", "10.00", "0.00"]
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
    inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    missed = [r for r in inbox if r["notification_type"] == "INSTALLMENT_MISSED" and not r["read_at"]]
    assert len(missed) == 1 and missed[0]["message"].endswith("尚欠 10.00")
    post("payments", amount="25", paid_on=today, pool_id=1)
    current = states()
    assert [s["paid"] for s in current] == ["15.00", "10.00", "0.00"]
    assert [s["remaining"] for s in current] == ["45.00", "0.00", "0.00"]
    assert seeded_client.post("/api/notifications/sync-reminders", headers=headers).status_code == 200
    inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
    assert not any(r["notification_type"] == "INSTALLMENT_MISSED" and not r["read_at"] for r in inbox)


@pytest.mark.parametrize("valid_paid", [0, 20])
def test_reversed_receipt_excluded_from_promises_reminders_and_pool(seeded_db, seeded_client, headers, monkeypatch, valid_paid):
    from uuid import uuid4
    from app.core.time import now_second
    from app.shared import audit
    from app.business.installments.collections import registration
    from app.business.shared.installments.dates import latest_payment_date

    db = seeded_db
    now = now_second()
    yesterday = now - timedelta(days=1)
    order = _order(db, order_type="HS", account_id=_account(db, "legacy-reversal").id)
    _buy(db, order.id, "70")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=now.date() - timedelta(days=5))
    db.commit()
    path = f"/api/installments/{item.id}/"

    def post(action, **data):
        result = seeded_client.post(path + action, headers={**headers, "Idempotency-Key": uuid4().hex}, json=data)
        assert result.status_code in (200, 201), result.text
        return result.json()

    with monkeypatch.context() as clock:
        for module in (audit, registration):
            clock.setattr(module, "now_second", lambda: yesterday)
        source = post("followups", result="承诺还款", promised_on=yesterday.date().isoformat(),
                      promised_amount="60", previous_id=None, note="约定还款")["id"]
    if valid_paid:
        post("payments", amount=str(valid_paid), paid_on=yesterday.date().isoformat(), pool_id=1)
    def missed_notices():
        result = seeded_client.post("/api/notifications/sync-reminders", headers=headers)
        assert result.status_code == 200, result.text
        inbox = seeded_client.get("/api/notifications/inbox?category=contract", headers=headers).json()["items"]
        return [n for n in inbox if n["notification_type"] == "INSTALLMENT_MISSED"]

    if valid_paid:
        original, = missed_notices()
        assert not original["read_at"]
    outstanding = str(60 - valid_paid)
    post("payments", amount=outstanding, paid_on=now.date().isoformat(), pool_id=2)
    if valid_paid:
        resolved, = missed_notices()
        assert resolved["read_at"]
    db.expire_all()
    # 模拟历史冲销后的合约及期次快照，原流水和操作审计均保留。
    flow = db.scalar(select(Cashflow).where(Cashflow.source_id == item.inst_no, Cashflow.pool_id == 2))
    db.add(Cashflow(flow_no="ZC88888", pool_id=2, occurred_on=now.date(), category="REVERSAL",
                    direction="OUT", amount=flow.amount, source_type="REVERSAL", source_id=flow.flow_no,
                    order_id=order.id, created_by="pytest", updated_by="pytest"))
    period = db.scalar(select(InstallmentSchedule).where(InstallmentSchedule.installment_id == item.id,
                                                        InstallmentSchedule.period_no == 1))
    item.paid_amount = period.received_amount = valid_paid
    item.status = "ACTIVE" if valid_paid else "PENDING"
    period.status = "PARTIAL" if valid_paid else "PENDING"
    period.received_on = yesterday.date() if valid_paid else None
    db.commit()
    row, = seeded_client.get("/api/installments", headers=headers, params={"order_id": order.id}).json()["items"]
    assert row["last_payment_pool_id"] == (1 if valid_paid else None)
    reversed_op, = [op for op in row["operation_operators"] if op["flow_no"] == flow.flow_no]
    assert reversed_op["is_reversed"] and Decimal(reversed_op["amount"]) == flow.amount
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    receipts = [r for r in detail["detail_view"]["execution_rows"] if r["category"] == "INSTALLMENT"]
    assert any(r["action"] == "分期还款（已冲销）" and Decimal(r["amount"]) == flow.amount for r in receipts)
    assert sum(Decimal(r["amount"]) for r in receipts if r["action"] == "分期还款") == valid_paid
    target = path + "operation-operators/" + reversed_op["operation_key"]
    changed = seeded_client.put(target, headers=headers, json={"operator_user_ids": [2]})
    assert changed.status_code == 409, changed.text
    db.refresh(flow)
    assert flow.operator_user_ids != [2]
    assert latest_payment_date(db, item) == (yesterday.date() if valid_paid else None)
    promise, = seeded_client.get(path + "followups", headers=headers).json()
    assert promise["fulfillment"] == {"status": "已失约", "paid": f"{valid_paid}.00",
                                      "remaining": f"{outstanding}.00", "late": False}
    missed, = missed_notices()
    assert not missed["read_at"]
    if valid_paid:
        assert missed["id"] == original["id"]
    assert missed_notices() == [missed]
    assert missed["message"].endswith(f"尚欠 {outstanding}.00")
    read = seeded_client.post("/api/notifications/read", headers=headers,
                              json={"ids": [missed["id"]], "category": "contract"})
    assert read.status_code == 200 and read.json()["read_ids"] == [missed["id"]]
    manual, = missed_notices()
    assert manual["read_at"]
    renewed = post("followups", result="承诺还款", promised_on=now.date().isoformat(), promised_amount=outstanding,
                   previous_id=source, rescheduled_from=source, note="重新约期")
    assert renewed["fulfillment"]["remaining"] == f"{outstanding}.00"
    cancelled = post("cancel", cancelled_on=yesterday.date().isoformat(), reason="终止",
                     refund_amount=str(valid_paid), refund_pool_id=1 if valid_paid else None)
    assert cancelled["installment"]["status"] == "CANCELLED"


@pytest.mark.parametrize("history_mode", ["ordered", "missing", "reordered"])
def test_rescheduled_queue_preserves_earlier_receipts(seeded_db, monkeypatch, history_mode):
    """连续重新约期跳过已替换承诺；缺失审计或乱序回款仍按原登记时点抵扣。"""
    from app.business.installments.collections import allocation, followups, promises
    from app.core.time import now_second
    from app.domain.foundation import AuditLog
    from app.shared.audit import record_audit

    db = seeded_db
    item = _contract(db, _order(db).id, down_payment="0", periods=1, per_period="100")
    now = now_second()
    history = []
    for index in range(20):
        previous = history[-1].id if history else None
        row = record_audit(db, action=followups.ACTION, entity_type=followups.ENTITY, entity_id=item.id,
                           after={"promised_amount": "100", "promised_on": now.date().isoformat(),
                                  "rescheduled_from": previous})
        row.occurred_at = now - timedelta(days=20 - index)
        history.append(row)
        if index == 0 and history_mode == "reordered":
            inst_pay(db, item.id, amount="1", paid_on=now.date(), actor="pytest", pool_id=1)
    for _ in range(9 if history_mode == "reordered" else 10):
        inst_pay(db, item.id, amount="1", paid_on=now.date(), actor="pytest", pool_id=1)
    logs = db.scalars(select(AuditLog).where(AuditLog.entity_id == item.inst_no,
                      AuditLog.action == "INSTALLMENT_PAYMENT").order_by(AuditLog.id)).all()
    if history_mode == "missing":
        flow = db.scalar(select(Cashflow).where(Cashflow.flow_no == logs[-1].after_json["flow_no"]))
        flow.created_at = history[0].occurred_at + timedelta(hours=1)
        db.delete(logs[-1])
    elif history_mode == "reordered":
        # 最后一笔的审计落在原承诺与第一次重新约期之间。
        logs[0].after_json, logs[-1].after_json = logs[-1].after_json, logs[0].after_json
    db.flush()
    visits = 0
    active = allocation._promise_active

    def count_visit(*args):
        nonlocal visits
        visits += 1
        return active(*args)

    monkeypatch.setattr(allocation, "_promise_active", count_visit)
    states = promises.fulfillment(db, [item], reversed(history), now.date())
    assert len(states) == 20
    assert sum(state["paid"] for state in states.values()) == 10
    assert all(states[row.id]["status"] == "已重新约期" for row in history[:-1])
    assert states[history[-1].id]["remaining"] == 90
    if history_mode == "ordered":
        assert states[history[-1].id]["paid"] == 10
        assert visits == len(logs)
    else:
        assert states[history[0].id]["paid"] == 1
        assert states[history[-1].id]["paid"] == 9
