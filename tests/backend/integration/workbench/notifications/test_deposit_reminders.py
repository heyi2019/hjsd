"""API-01 押金提醒的余额、可见范围和结清状态。"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.users import User
from app.workbench.notifications import service as notification_service


def test_deposit_reminders_use_outstanding_balance_and_current_pool_access(seeded_db):
    """押金仅提醒登记人时识别改名前后的记录，仍按当前账户权限和在押余额提醒。"""
    from app.domain.enums import AuditAction
    from app.shared.audit import record_audit
    from app.domain.options import OptionSet
    from app.domain.foundation import Pool
    from app.domain.trade_models.deposit_rebate import Deposit
    from app.workbench.notifications.deposits import sync_deposit_notifications_for_user
    from app.workbench.notifications.query import inbox_page

    today = date.today()
    pool = Pool(code="DEPOSIT_TEST", name="押金测试")
    seeded_db.add(pool)
    seeded_db.flush()
    username = seeded_db.get(User, 1).username
    record_audit(seeded_db, action=AuditAction.USER_UPDATE, entity_type="user", entity_id=1,
                 actor="former-login", before={"username": "former-login"}, after={"username": username})
    user = CurrentUser.build(id=1, username=username, roles=["OPERATOR"], pool_ids=frozenset({pool.id}))
    def add(**changes):
        values = dict(pool_id=pool.id, paid_amount=100, paid_on=today - timedelta(days=10),
                      expected_release_on=today - timedelta(days=1), created_by=username)
        seeded_db.add(Deposit(**{**values, **changes}))
    add(created_by="former-login", returned_amount=20, lost_amount=10, status="PARTIALLY_LOST")
    add(expected_release_on=None)
    add(status="CANCELLED")
    add(returned_amount=100, status="RETURNED")
    add(expected_release_on=today)
    add(created_by="two")
    seeded_db.flush()
    assert sync_deposit_notifications_for_user(seeded_db, user, as_of=today) == 0
    seeded_db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "deposit_overdue_days", "label": "1"}, {"value": "deposit_holding_days", "label": "10"},
        {"value": "deposit_creator_only", "label": "1"}, {"value": "deposit_latest_pinned", "label": "1"}]))
    seeded_db.flush()
    denied = CurrentUser.build(id=1, username=username, roles=["OPERATOR"])
    assert sync_deposit_notifications_for_user(seeded_db, denied, as_of=today) == 0
    assert sync_deposit_notifications_for_user(seeded_db, user, as_of=today) == 2
    assert sync_deposit_notifications_for_user(seeded_db, user, as_of=today) == 0
    def inbox(viewer, category):
        return inbox_page(seeded_db, recipient_user_id=1, category=category, cursor=None, limit=10, user=viewer)[0]
    assert len(inbox(user, "deposit")) == 2
    assert inbox(user, "funds") == inbox(user, "deposit")
    assert not inbox(denied, "funds")
    latest = inbox(user, "latest")
    assert any("70.00" in item.message and item.is_pinned for item in latest)
    first, cursor = inbox_page(seeded_db, recipient_user_id=1, category="latest", cursor=None, limit=1, user=user)
    assert cursor
    second, end = inbox_page(seeded_db, recipient_user_id=1, category="latest", cursor=cursor, limit=1, user=user)
    assert first + second == latest
    assert end is None
    assert not inbox(denied, "deposit")
    assert not inbox(denied, "latest")
    from app.workbench.notifications.automation import resolve_completed_reminders

    config = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
    config.options = [*config.options, {"value": "auto_read_deposit", "label": "1"}]
    deposit = seeded_db.scalar(select(Deposit).where(Deposit.status == "PARTIALLY_LOST", Deposit.pool_id == pool.id))
    seeded_db.flush()
    assert deposit.created_by == "former-login"
    assert resolve_completed_reminders(seeded_db, user) == 0
    from app.workbench.notifications.router import sync_reminders

    notice = seeded_db.scalar(select(Notification).where(
        Notification.notification_type == "DEPOSIT_OUTSTANDING", Notification.entity_id == str(deposit.id),
        Notification.recipient_user_id == user.id,
    ))
    manual = seeded_db.scalar(select(Notification).where(
        Notification.notification_type == "DEPOSIT_OUTSTANDING", Notification.id != notice.id,
        Notification.recipient_user_id == user.id,
    ))
    notification_service.mark_read_batch(seeded_db, [manual.id], recipient_user_id=user.id, actor=user.username)
    held = seeded_db.get(Deposit, int(manual.entity_id))
    held.returned_amount = Decimal("15.00")
    held.status = "PARTIALLY_RETURNED"
    number = notice.notification_no
    deposit.returned_amount = Decimal("35.25")
    seeded_db.flush()
    assert sync_reminders(seeded_db, denied).get("updated", 0) == 0
    assert notice.message.endswith("仍在押 70.00")
    assert sync_reminders(seeded_db, user).get("updated") == 1
    assert manual.read_at is not None and manual.message.endswith("仍在押 100.00")
    assert notice.message.endswith("仍在押 54.75")
    assert notice.notification_no == number and notice.read_at is None
    assert sync_reminders(seeded_db, user).get("updated", 0) == 0
    deposit.lost_amount = Decimal("20.50")
    seeded_db.flush()
    assert sync_reminders(seeded_db, user).get("updated") == 1
    assert notice.message.endswith("仍在押 44.25")
    assert len(inbox(user, "deposit")) == 2
    deposit.returned_amount = Decimal("79.50")
    seeded_db.flush()
    assert resolve_completed_reminders(seeded_db, denied) == 0
    assert resolve_completed_reminders(seeded_db, user) == 1
    assert resolve_completed_reminders(seeded_db, user) == 0
    assert sync_reminders(seeded_db, user).get("updated", 0) == 0
    assert notice.read_at is not None and notice.message.endswith("仍在押 44.25")
    assert [item.id for item in inbox(user, "todo")] == [manual.id]
    held.returned_amount = held.paid_amount
    held.status = "RETURNED"
    seeded_db.flush()
    assert not inbox(user, "todo")
    assert all(row.completed_label for row in inbox(user, "latest"))
    assert {item.id: item.completed_label for item in inbox(user, "funds")} == {
        notice.id: "已结清", manual.id: "已退回",
    }
