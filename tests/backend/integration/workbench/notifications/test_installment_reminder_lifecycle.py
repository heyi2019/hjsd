"""NOTIFY-02 展期、取消、回收和补收后的提醒状态。"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.options import OptionSet

from integration.workbench.notifications.installment_reminder_data import (
    TODAY, _user, _schedule, _sync, _notifications,
)


def test_extension_retires_old_due_and_overdue_then_reminds_once_per_new_date(seeded_db):
    from app.business.installments.repayments.extend import extend_schedule
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync

    db = seeded_db
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                     options=[{"value": "installment_due_days", "label": "0"}]))
    _, period = _schedule(db, 1, due=TODAY)
    user = _user()
    assert sync(db, user, as_of=TODAY) == (1, 0, 0)
    assert sync(db, user, as_of=TODAY + timedelta(days=1)) == (1, 1, 0)
    new_date = TODAY + timedelta(days=3)
    extend_schedule(db, period.installment_id, period_no=1, new_due_on=new_date, actor="pytest", reason="延期")
    assert sync(db, user, as_of=TODAY + timedelta(days=1)) == (0, 1, 0)
    assert sync(db, user, as_of=new_date) == (1, 0, 0)
    assert sync(db, user, as_of=new_date) == (0, 0, 0)
    assert sync(db, user, as_of=new_date + timedelta(days=1)) == (1, 1, 0)
    assert sync(db, user, as_of=new_date + timedelta(days=2)) == (0, 0, 0)
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 4
    for row in rows:
        assert (row.read_at is None) == (str(new_date) in row.message and row.notification_type == "INSTALLMENT_OVERDUE")


def test_cancelled_contract_retires_due_and_overdue_preserving_history(seeded_db):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync
    from app.business.installments.dispositions.cancel import cancel_installment
    from integration.shared.installment_service_data import _account, _buy, _contract, _order

    db = seeded_db
    order = _order(db, order_type="HS", owner_id=1, account_id=_account(db, "cancel-notices").id)
    _buy(db, order.id, "70")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=TODAY)
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                     options=[{"value": "installment_due_days", "label": "0"}]))
    db.flush()
    user = _user()
    tomorrow = TODAY + timedelta(days=1)
    assert sync(db, user, as_of=TODAY) == (1, 0, 0)
    assert sync(db, user, as_of=tomorrow) == (1, 1, 0)
    cancel_installment(db, item.id, cancelled_on=tomorrow, actor="pytest", reason="取消",
                       refund_amount=Decimal("0"), refund_pool_id=None)
    assert sync(db, user, as_of=tomorrow) == (0, 1, 0)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 2 and all(row.read_at and item.inst_no in row.message for row in rows)


def test_recovered_contract_retires_only_its_own_period_notices(seeded_db):
    from app.business.installments.dispositions.recovery import recover_account
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync
    from integration.shared.installment_service_data import _account, _buy, _contract, _order

    db = seeded_db
    order = _order(db, order_type="HS", owner_id=1, account_id=_account(db, "recover-notices").id)
    _buy(db, order.id, "70")
    day = date.today() - timedelta(days=1)
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=day)
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                     options=[{"value": "installment_due_days", "label": "0"}]))
    _, other = _schedule(db, 99, due=day)
    user = _user()
    assert sync(db, user, as_of=day) == (2, 0, 0)
    assert sync(db, user, as_of=date.today()) == (2, 2, 0)
    recover_account(db, item.id, occurred_on=date.today(), recovery_cost=Decimal("30"), actor="pytest", note="回收")
    assert sync(db, user, as_of=date.today()) == (0, 1, 0)
    assert sync(db, user, as_of=date.today()) == (0, 0, 0)
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 4
    for row in rows:
        assert (row.read_at is None) == (row.entity_id == str(other.id) and row.notification_type == "INSTALLMENT_OVERDUE")


def test_period_balance_refresh_preserves_read_message_and_number(seeded_db):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync

    db = seeded_db
    _, period = _schedule(db, 1)
    assert _sync(db, _user()) == 1
    notice, = _notifications(db)
    number = notice.notification_no
    period.waived_amount = Decimal("25")
    db.flush()
    assert sync(db, _user(), as_of=TODAY) == (0, 0, 1)
    assert notice.message.endswith("待还 75.00")
    from app.workbench.notifications.service import mark_read_batch
    mark_read_batch(db, [notice.id], recipient_user_id=1, actor="pytest")
    period.received_amount = Decimal("40")
    db.flush()
    assert sync(db, _user(), as_of=TODAY) == (0, 0, 0)
    db.expire_all()
    saved, = _notifications(db)
    assert saved.notification_no == number and saved.read_at and saved.message.endswith("待还 75.00")


def test_reopen_auto_read_period_notice_after_receipt_correction(seeded_db):
    """实收更正后只恢复当期系统自动关闭的提醒，忽略人工已读和被替代的到期提醒。"""
    from app.workbench.notifications.automation import resolve_completed_reminders
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync
    from app.workbench.notifications.service import mark_read_batch

    db, user = seeded_db, _user()
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "installment_due_days", "label": "1"}, {"value": "auto_read_installment", "label": "1"},
    ]))
    _, defaulted = _schedule(db, 1, due=TODAY, status="DEFAULTED")
    _, manual = _schedule(db, 2, due=TODAY)
    tomorrow = TODAY + timedelta(days=1)
    _, due = _schedule(db, 3, due=tomorrow)
    _, overdue = _schedule(db, 4, due=TODAY)
    assert sync(db, user, as_of=TODAY) == (4, 0, 0)
    assert sync(db, user, as_of=tomorrow) == (3, 3, 0)
    rows = {item.entity_id: item for item in _notifications(db)}
    manual_id = rows[str(manual.id)].id
    mark_read_batch(db, [manual_id], recipient_user_id=user.id, actor="pytest")
    for period in (defaulted, manual, due, overdue):
        period.received_amount = Decimal("100")
    db.flush()
    assert sync(db, user, as_of=tomorrow)[1] == 1
    assert resolve_completed_reminders(db, user) == 2
    for period in (defaulted, manual, due, overdue):
        period.received_amount = Decimal("40")
    db.flush()
    assert sync(db, user, as_of=tomorrow) == (0, 0, 3)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    db.expire_all()
    notices = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(notices) == 7
    assert {(row.entity_id, row.notification_type) for row in notices if row.read_at is None} == {
        (str(defaulted.id), "INSTALLMENT_OVERDUE"), (str(overdue.id), "INSTALLMENT_OVERDUE"),
        (str(due.id), "INSTALLMENT_DUE"),
    }
    assert all(row.message.endswith("待还 60.00") for row in notices if row.read_at is None)
    assert db.get(Notification, manual_id).read_at


def test_due_notice_only_retires_when_recipient_gets_overdue_notice(seeded_db):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync

    db = seeded_db
    config = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "installment_due_days", "label": "0"},
        {"value": "overdue_installments_enabled", "label": "0"},
    ])
    db.add(config)
    _schedule(db, 1, due=TODAY)
    user = _user()
    other = CurrentUser.build(id=2, username="second", roles=["ADMIN"], owner_scope="ALL")
    tomorrow = TODAY + timedelta(days=1)
    assert sync(db, user, as_of=TODAY) == (1, 0, 0)
    assert sync(db, other, as_of=TODAY) == (1, 0, 0)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    config.options = [config.options[0], {"value": "overdue_installments_enabled", "label": "1"}]
    db.flush()
    assert sync(db, user, as_of=tomorrow) == (1, 1, 0)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    db.expire_all()
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 3
    assert {(r.recipient_user_id, r.notification_type) for r in rows if not r.read_at} == {
        (user.id, "INSTALLMENT_OVERDUE"), (other.id, "INSTALLMENT_DUE"),
    }


def test_overdue_operator_and_read_interval(seeded_db):
    from app.core.time import now_second

    db = seeded_db
    settings = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                         options=[{"value": "notify_overdue", "label": '{"audience":"operator","repeat":2}'}])
    db.add(settings)
    order, _ = _schedule(db, 1)
    user = _user()
    assert _sync(db, user) == 0
    order.form_extra = {**(order.form_extra or {}), "sell_responsible_ids": [user.id]}
    db.flush()
    assert _sync(db, user) == 1
    notice, = _notifications(db)
    notice.updated_by = user.username
    notice.read_at = now_second() - timedelta(days=1)
    db.flush()
    assert _sync(db, user) == 0
    notice.read_at = now_second() - timedelta(days=3)
    db.flush()
    assert _sync(db, user) == 1
    assert _sync(db, user) == 0
    assert len(_notifications(db)) == 2


def test_overdue_combined_recipients_union_and_scope(seeded_db):
    db = seeded_db
    setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "notify_overdue", "label": '{"audience":["owner","operator","roles","users"],"roles":["ADMIN"],"users":[2]}'}
    ])
    db.add(setting)
    _schedule(db, 1)
    other, _ = _schedule(db, 2, owner=2)
    other.form_extra = {**(other.form_extra or {}), "sell_responsible_ids": [1]}
    db.flush()
    assert _sync(db, _user()) == 1
    assert _sync(db, _user()) == 0
    assert _sync(db, _user(2)) == 1
    assert len(_notifications(db, 2)) == 1
