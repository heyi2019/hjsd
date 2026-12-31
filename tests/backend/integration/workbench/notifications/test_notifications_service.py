"""API-01 通知读写规则与库存提醒。"""
from __future__ import annotations

from datetime import date, datetime, timedelta
from decimal import Decimal
import base64
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED
from app.shared.notification_writes import create_notifications
from app.workbench.notifications import query as notification_query
from app.workbench.notifications import service as notification_service
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event

pytestmark = pytest.mark.db


def _make_unread(seeded_db, *, recipient_user_id=2, notification_type="SYSTEM", title="测试通知",
                 message="内容", entity_type="rebate", entity_id="RB-1"):
    return create_notifications(
        seeded_db, notification_type=notification_type, title=title, entity_type=entity_type,
        deliveries=[(recipient_user_id, entity_id, message)], actor="pytest",
    )[0]


def test_inventory_reminder_uses_default_for_noncanonical_or_out_of_range_days(seeded_db):
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import REMINDER_CODE
    from app.shared.reminder_config import read_reminder_config

    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if setting is None:
        setting = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False, options=[])
        seeded_db.add(setting)
    for value, expected in [
        ("1", 1), ("014", 14), ("365", 365), ("0" * 5000 + "1", 1),
        ("0", 7), ("366", 7), ("1e2", 7), ("1.0", 7), ("+14", 7),
        (" 14 ", 7), ("1\n", 7), ("１４", 7), ("9" * 5000, 7),
    ]:
        setting.options = [{"value": "inventory_aging_days", "label": value}]
        seeded_db.flush()
        assert read_reminder_config(seeded_db)["inventory_aging_days"] == expected, value


def test_create_notification_rejects_blank_message_title_and_entity(seeded_db):
    """通知标题、消息及来源字段不能为空。"""
    valid = (2, "1", "m")
    for title, entity, deliveries, message in (
        ("   ", "e", [valid], "通知标题和内容不能为空"),
        ("t", "e", [valid, (2, "2", "\n")], "通知标题和内容不能为空"),
        ("t", "  ", [valid], "通知来源对象不能为空"),
        ("t", "e", [valid, (2, "  ", "m")], "通知来源对象不能为空"),
    ):
        with pytest.raises(Validation, match=message):
            create_notifications(
                seeded_db, notification_type="X", title=title, entity_type=entity, deliveries=deliveries,
            )


def test_list_notifications_unread_only_filters(seeded_db, seeded_client):
    a = _make_unread(seeded_db, entity_id="A")
    b = _make_unread(seeded_db, entity_id="B")
    notification_service.mark_read_batch(seeded_db, [a.id], recipient_user_id=2, actor="pytest")
    unread, cursor = notification_query.inbox_page(seeded_db, recipient_user_id=2, category="latest", cursor=None, limit=10)
    assert [n.id for n in unread] == [b.id]
    assert cursor is None
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1)
    profit = {"recipient_user_id": 1, "entity_type": "order", "entity_id": order.order_no}
    first = _make_unread(seeded_db, notification_type="PROFIT_PENDING", **profit)
    second = _make_unread(seeded_db, notification_type="PROFIT_ALLOCATED", **profit)
    third = _make_unread(seeded_db, notification_type="PROFIT_PENDING", **profit)
    fourth = _make_unread(seeded_db, notification_type="PROFIT_PENDING", **profit)
    notification_service.mark_read_batch(seeded_db, [second.id], recipient_user_id=1, actor="pytest")
    headers = {"X-Dev-User": "admin"}
    page = seeded_client.get("/api/notifications/inbox", params={"category": "sale", "limit": 2}, headers=headers)
    assert page.status_code == 200
    result = page.json()
    assert [item["id"] for item in result["items"]] == [fourth.id, third.id]
    assert result["next_cursor"]
    notification_service.mark_read_batch(seeded_db, [fourth.id, first.id], recipient_user_id=1, actor="pytest")
    page = seeded_client.get("/api/notifications/inbox", params={"category": "sale", "limit": 2, "cursor": result["next_cursor"]}, headers=headers)
    assert [item["id"] for item in page.json()["items"]] == [first.id, second.id]
    assert page.json()["next_cursor"] is None
    latest = seeded_client.get("/api/notifications/inbox", params={"category": "latest"}, headers=headers)
    assert [item["id"] for item in latest.json()["items"]] == [third.id]
    invalid_cursor = base64.urlsafe_b64encode(json.dumps({"category": "latest", "phase": "read", "snapshot": "2026-11-21T00:00:00", "time": "2026-11-21T00:00:00", "id": 1}).encode()).decode()
    invalid = seeded_client.get("/api/notifications/inbox", params={"category": "latest", "cursor": invalid_cursor}, headers=headers)
    assert invalid.status_code == 422
    batch = [_make_unread(seeded_db, notification_type="PROFIT_PENDING", **profit) for _ in range(3)]
    first_page = seeded_client.get("/api/notifications/inbox", params={"category": "sale", "limit": 1}, headers=headers).json()
    assert first_page["items"][0]["id"] == batch[2].id
    notification_service.mark_read_batch(seeded_db, [batch[1].id], recipient_user_id=1, actor="pytest")
    second_page = seeded_client.get("/api/notifications/inbox", params={"category": "sale", "limit": 1, "cursor": first_page["next_cursor"]}, headers=headers).json()
    assert second_page["items"][0]["id"] == batch[1].id
    third_page = seeded_client.get("/api/notifications/inbox", params={"category": "sale", "limit": 1, "cursor": second_page["next_cursor"]}, headers=headers).json()
    assert third_page["items"][0]["id"] == batch[0].id


@pytest.mark.parametrize(("group", "category", "kind"), [
    ("profit_allocated", "sale", PROFIT_ALLOCATED),
    ("inventory", "inventory", notification_service.INVENTORY_AGING),
    ("overdue", "contract", notification_service.INSTALLMENT_OVERDUE),
])
def test_latest_visibility_and_pinning_are_independent_of_category(seeded_db, group, category, kind):
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import REMINDER_CODE

    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if setting is None:
        setting = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False, options=[])
        seeded_db.add(setting)
    reminder = _make_unread(seeded_db, notification_type=kind)
    newer = _make_unread(seeded_db)

    def page(tab):
        items, _ = notification_query.inbox_page(seeded_db, recipient_user_id=2, category=tab, cursor=None, limit=10)
        return [(item.id, item.is_pinned) for item in items]

    for shown, pinned, expected in [
        ("1", "1", [(reminder.id, True), (newer.id, False)]),
        ("1", "0", [(newer.id, False), (reminder.id, False)]),
        ("0", "1", [(newer.id, False)]),
    ]:
        setting.options = [{"value": f"{group}_latest_visible", "label": shown},
                           {"value": f"{group}_latest_pinned", "label": pinned}]
        seeded_db.flush()
        assert page("latest") == expected
        assert page(category) == [(reminder.id, False)]


def test_notification_cursor_keeps_later_unread_after_previous_page_is_read(seeded_db):
    rows = [_make_unread(seeded_db, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=str(i)) for i in range(3)]
    other = _make_unread(seeded_db, notification_type="PROFIT_ALLOCATED", entity_type="other")
    seeded_db.delete(other)
    seeded_db.flush()
    first, cursor = notification_query.inbox_page(seeded_db, recipient_user_id=2, category="sale", cursor=None, limit=2)
    assert [item.id for item in first] == [rows[2].id, rows[1].id]
    notification_service.mark_read_batch(seeded_db, [item.id for item in first], recipient_user_id=2, actor="pytest")
    second, _ = notification_query.inbox_page(seeded_db, recipient_user_id=2, category="sale", cursor=cursor, limit=2)
    assert [item.id for item in second] == [rows[0].id]
    for row in rows:
        row.read_at = None
    rows[0].created_at = datetime(2026, 11, 22, 10)
    rows[1].created_at = datetime(2026, 11, 21, 10)
    rows[2].created_at = datetime(2026, 11, 21, 10)
    seeded_db.flush()
    first, cursor = notification_query.inbox_page(seeded_db, recipient_user_id=2, category="sale", cursor=None, limit=2)
    assert [item.id for item in first] == [rows[0].id, rows[2].id]
    next_page, _ = notification_query.inbox_page(seeded_db, recipient_user_id=2, category="sale", cursor=cursor, limit=2)
    assert [item.id for item in next_page] == [rows[1].id]


def test_pending_profit_target_uses_exact_order_and_owner_scope(seeded_client, seeded_db):
    account = seeded_db.get(User, 2)
    account.role = "OPERATOR"
    account.owner_scope = "SELF"
    account.pool_ids = [1]
    seeded_db.flush()  # 建单会加锁重读负责人，先保存测试账号的范围。
    visible = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=2, account_snapshot={"game_account": "visible-aging"})
    hidden = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1)
    pending = _make_unread(seeded_db, recipient_user_id=2, notification_type="PROFIT_PENDING", entity_type="order", entity_id=visible.order_no)
    _make_unread(seeded_db, recipient_user_id=2, notification_type="PROFIT_PENDING", entity_type="other")
    user = CurrentUser.build(id=2, username="seeduser2", roles=["OPERATOR"], owner_scope="SELF")
    auth = {"Authorization": f"Bearer {build_access_token(user)}"}
    response = seeded_client.get("/api/notifications/pending-order", headers=auth)
    assert response.status_code == 200, response.text
    assert response.json() == {"order_no": visible.order_no, "order_id": visible.id, "notification_id": pending.id}
    response = seeded_client.get("/api/notifications/pending-order", params={"notification_id": pending.id}, headers=auth)
    assert response.json() == {"order_no": visible.order_no, "order_id": visible.id, "notification_id": pending.id}
    response = seeded_client.get("/api/notifications/pending-order", params={"notification_id": pending.id}, headers={"X-Dev-User": "admin"})
    assert response.json() == {"order_no": None, "order_id": None}
    pending.entity_id = hidden.order_no
    seeded_db.flush()
    response = seeded_client.get("/api/notifications/pending-order", headers=auth)
    assert response.status_code == 200, response.text
    assert response.json() == {"order_no": None, "order_id": None}
    notification_service.mark_read_batch(seeded_db, [pending.id], recipient_user_id=2, actor="pytest")
    assert seeded_client.get("/api/notifications/pending-order", params={"notification_id": pending.id}, headers=auth).json() == {"order_no": None, "order_id": None}
    response = seeded_client.get("/api/notifications/pending-order", headers=auth)
    assert response.json() == {"order_no": None, "order_id": None}
    _buy(seeded_db, visible)
    account = seeded_db.get(Account, visible.account_id)
    account.inventory_entry_at = datetime(2020, 1, 1)
    seeded_db.flush()
    from unittest.mock import patch
    from app.workbench.notifications import _writes

    with patch.object(_writes, "lock_recipient", wraps=_writes.lock_recipient) as lock, \
            patch.object(_writes, "read_reminder_config", wraps=_writes.read_reminder_config) as rules:
        sync = seeded_client.post("/api/notifications/sync-reminders", headers=auth)
        lock.assert_called_once()
        rules.assert_called_once()
    assert sync.status_code == 200, sync.text
    rows = seeded_client.get("/api/notifications/inbox", params={"category": "inventory"}, headers=auth).json()["items"]
    item = next(row for row in rows if row["entity_id"] == str(account.id))
    assert visible.order_no in item["message"]
    assert "成本 500.00" in item["message"]
    assert seeded_client.post("/api/notifications/read", json={"ids": [item["id"]], "category": "inventory"}, headers=auth).status_code == 200
    assert seeded_client.post("/api/notifications/sync-reminders", headers=auth).status_code == 200
    read_rows = seeded_client.get("/api/notifications/inbox", params={"category": "inventory"}, headers=auth).json()["items"]
    assert len([row for row in read_rows if row["entity_id"] == str(account.id) and row["read_at"] is not None]) == 1
    visible.owner_id = 1
    seeded_db.flush()
    for path, params in [("/api/notifications/inbox", {"category": "inventory"})]:
        response = seeded_client.get(path, params=params, headers=auth)
        assert response.status_code == 200
        assert not any(row["id"] == item["id"] for row in response.json()["items"])


def test_inventory_reminder_omits_cost_without_amount_access(seeded_db):
    """仅能查看库存的订单负责人仍收到超期消息，正文不保存未授权金额。"""
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user

    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", owner_id=2,
                         account_snapshot={"game_account": "aging-no-finance"})
    _buy(seeded_db, order)
    account = seeded_db.get(Account, order.account_id)
    account.inventory_entry_at = datetime(2020, 1, 1)
    seeded_db.flush()
    user = CurrentUser(id=2, username="seeduser2", permissions=frozenset({"notification.read", "inventory.read"}))
    assert sync_inventory_notifications_for_user(seeded_db, user) == (1, 0)
    notice = seeded_db.scalars(select(Notification).where(
        Notification.notification_type == "INVENTORY_AGING", Notification.recipient_user_id == user.id,
    )).one()
    assert order.order_no in notice.message and "超过 7 天" in notice.message
    assert "500" not in notice.message
    notice.message = notice.message.replace("超过 7 天", "超过 10 天")
    account.cost_amount = Decimal("425.75")
    seeded_db.flush()
    assert sync_inventory_notifications_for_user(seeded_db, user) == (0, 1)
    assert "成本 —" in notice.message and "超过 7 天" in notice.message
    assert "425.75" not in notice.message


def test_inventory_reminder_rechecks_historical_amount_scope(seeded_db):
    """按读取权限展示历史成本，库存换单保留旧消息且现单独立提醒。"""
    from app.domain.foundation import Pool
    from app.finance.cashflow.writes.create import create_cashflow

    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", owner_id=2,
                         account_snapshot={"game_account": "aging-revoke"})
    _buy(seeded_db, order)
    pool = Pool(code="AGING_SECOND", name="库存提醒第二账户")
    seeded_db.add(pool)
    seeded_db.flush()
    create_cashflow(seeded_db, pool_id=pool.id, occurred_on=TODAY, direction="OUT", category="OTHER",
                    amount="5", actor="pytest", order_id=order.id)
    original = f"订单 {order.order_no} · GAME · 成本 321.45 · 库存 KU_00123 已超过 7 天"
    notice = _make_unread(seeded_db, recipient_user_id=2, notification_type="INVENTORY_AGING",
                          entity_type="account", entity_id=str(order.account_id), message=original)

    def read(pools, finance=True):
        permissions = {"notification.read", "inventory.read"}
        if finance:
            permissions.add("finance.read")
        user = CurrentUser(id=2, username="seeduser2", permissions=frozenset(permissions), pool_ids=frozenset(pools))
        for category in ("latest", "inventory"):
            rows, _ = notification_query.inbox_page(
                seeded_db, recipient_user_id=2, user=user, category=category, limit=10, cursor=None,
            )
            item, = rows
            assert item.id == notice.id and "已超过 7 天" in item.message
            yield item.message

    full = [1, pool.id]
    assert list(read(full)) == [original, original]
    for messages in (read([1]), read([]), read(full, finance=False)):
        assert all("321.45" not in message for message in messages)
    seeded_db.refresh(notice)
    assert notice.message == original
    notice.message = original.replace(order.order_no, "HS9999")
    seeded_db.flush()
    assert all("321.45" not in message for message in read(full))

    # 换单前的同库存提醒，无论已读还是未读，都不能挡住现单首次提醒。
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user

    old_message = notice.message
    previous = _make_unread(seeded_db, recipient_user_id=2, notification_type="INVENTORY_AGING",
                            entity_type="account", entity_id=str(order.account_id),
                            message=original.replace(order.order_no, "HS9998"))
    previous.read_at = datetime(2020, 1, 2)
    seeded_db.get(Account, order.account_id).inventory_entry_at = datetime(2020, 1, 1)
    seeded_db.flush()
    user = CurrentUser.build(id=2, username="seeduser2", roles=["ADMIN"], owner_scope="ALL")
    assert sync_inventory_notifications_for_user(seeded_db, user) == (1, 0)
    assert sync_inventory_notifications_for_user(seeded_db, user) == (0, 0)
    assert notice.message == old_message and notice.read_at is None
    assert previous.message.startswith("订单 HS9998 · ") and previous.read_at is not None
    current = seeded_db.scalars(select(Notification).where(
        Notification.recipient_user_id == user.id, Notification.notification_type == "INVENTORY_AGING",
        Notification.entity_id == str(order.account_id), Notification.id.notin_([notice.id, previous.id]),
    )).one()
    assert current.message.startswith(f"订单 {order.order_no} · ") and current.read_at is None


def test_inventory_reminder_respects_calendar_threshold_and_changes(seeded_db, monkeypatch):
    from app.domain.options import OptionSet
    from app.workbench.notifications import inventory
    from app.shared.options.fixed_option_codes import REMINDER_CODE

    class FixedDate(date):
        @classmethod
        def today(cls):
            return cls(2026, 11, 22)

    monkeypatch.setattr(inventory, "date", FixedDate)
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if setting is None:
        setting = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False, options=[])
        seeded_db.add(setting)
    setting.options = [{"value": "inventory_aging_days", "label": "7"}]
    entries = []
    for index, (age, hour) in enumerate(((8, 12), (7, 0), (7, 12), (6, 12))):
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1, account_snapshot={"game_account": f"aging-boundary-{index}"})
        _buy(seeded_db, order)
        account = seeded_db.get(Account, order.account_id)
        account.inventory_entry_at = datetime(2026, 11, 22, hour) - timedelta(days=age)
        entries.append(str(account.id))
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    assert inventory.sync_inventory_notifications_for_user(seeded_db, user) == (1, 0)
    def notified():
        return {item.entity_id for item in seeded_db.scalars(select(Notification).where(Notification.recipient_user_id == 1, Notification.notification_type == "INVENTORY_AGING")).all()}
    assert notified() == {entries[0]}
    from app.workbench.notifications.router import sync_reminders

    notice = seeded_db.scalars(select(Notification).where(
        Notification.recipient_user_id == user.id, Notification.notification_type == "INVENTORY_AGING",
        Notification.entity_id == entries[0],
    )).one()
    account = seeded_db.get(Account, int(entries[0]))
    account.cost_amount = Decimal("425.75")
    setting.options = [{"value": "inventory_aging_days", "label": "6"}]
    seeded_db.flush()
    assert sync_reminders(seeded_db, user) == {"created": 2, "updated": 1}
    assert "成本 425.75" in notice.message and "已超过 6 天" in notice.message
    assert sync_reminders(seeded_db, user) == {"created": 0}
    notice.read_at = datetime(2026, 11, 22, 10)
    account.cost_amount = Decimal("500.00")
    seeded_db.flush()
    assert sync_reminders(seeded_db, user) == {"created": 0}
    assert "成本 425.75" in notice.message
    assert notified() == {entries[0], entries[1], entries[2]}
    assert inventory.sync_inventory_notifications_for_user(seeded_db, user) == (0, 0)
    order.owner_id = 2
    setting.options = [{"value": "inventory_aging_days", "label": "5"}, {"value": "inventory_owner_only", "label": "1"}]
    seeded_db.flush()
    assert inventory.sync_inventory_notifications_for_user(seeded_db, user) == (0, 2)
    setting.options = setting.options[:1]
    seeded_db.flush()
    assert inventory.sync_inventory_notifications_for_user(seeded_db, user) == (1, 0)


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


def test_unset_inventory_reminder_does_not_generate_alerts(seeded_db):
    from app.business.inventory.reminders import dashboard_inventory_summary
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import REMINDER_CODE
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user

    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if setting is None:
        setting = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False, options=[])
        seeded_db.add(setting)
    setting.options = [{"value": "inventory_aging_days", "label": "UNSET"}]
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1, account_snapshot={"game_account": "aging-unset"})
    account = seeded_db.get(Account, order.account_id)
    account.inventory_entry_at = datetime(2020, 1, 1)
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    assert sync_inventory_notifications_for_user(seeded_db, user) == (0, 0)
    summary = dashboard_inventory_summary(seeded_db, reminder_days=None, user=user)
    assert summary["account_count"] >= 1
    assert summary["aging_count"] == 0


def test_inventory_type_days_and_repeat_after_read(seeded_db, monkeypatch):
    from app.business.inventory.reminders import dashboard_inventory_summary
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import REMINDER_CODE
    from app.shared.reminder_config import read_reminder_config
    from app.workbench.notifications import inventory

    now = datetime.combine(date.today(), datetime.min.time())
    monkeypatch.setattr(inventory, "now_second", lambda: now)
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if setting is None:
        setting = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False)
        seeded_db.add(setting)
    setting.options = [{"value": "inventory_aging_days", "label": "7"},
                       {"value": "inventory_hs_days", "label": "10"},
                       {"value": "inventory_th_days", "label": "3"},
                       {"value": "inventory_repeat_days", "label": "2"}]
    ids = {}
    for code, age in (("HS", 9), ("TH", 4), ("DG", 8)):
        order = create_order(seeded_db, order_type=code, trade_date=date(2026, 10, 4), actor="pytest",
                             owner_id=1, account_snapshot={"game_account": f"repeat-{code}"})
        if code != "DG":
            _buy(seeded_db, order)
        ids[code] = str(order.account_id)
        seeded_db.get(Account, order.account_id).inventory_entry_at = now - timedelta(days=age)
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    config = read_reminder_config(seeded_db)
    summary = dashboard_inventory_summary(seeded_db, reminder_days=config["inventory_aging_days"],
                                          days_by_type=config["inventory_days_by_type"], user=user)
    assert summary["aging_count"] == 2
    sync = inventory.sync_inventory_notifications_for_user
    assert sync(seeded_db, user) == (2, 0)
    messages = {m.entity_id: m for m in seeded_db.scalars(select(Notification).where(
        Notification.notification_type == "INVENTORY_AGING", Notification.recipient_user_id == user.id))}
    assert set(messages) == {ids["TH"], ids["DG"]}
    assert "超过 3 天" in messages[ids["TH"]].message
    assert "超过 7 天" in messages[ids["DG"]].message
    messages[ids["TH"]].read_at = now - timedelta(days=2) + timedelta(seconds=1)
    seeded_db.flush()
    assert sync(seeded_db, user) == (0, 0)
    messages[ids["TH"]].read_at = now - timedelta(days=2)
    seeded_db.flush()
    assert sync(seeded_db, user) == (1, 0)
    assert sync(seeded_db, user) == (0, 0)


def test_inventory_sync_batches_numbers_and_is_idempotent(seeded_db):
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user
    for i in range(4):
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1, account_snapshot={"game_account": f"aging-batch-{i}"})
        _buy(seeded_db, order)
        seeded_db.get(Account, order.account_id).inventory_entry_at = datetime(2020, 1, 1)
    seeded_db.flush()
    statements = []
    def record_sql(_conn, _cursor, statement, _parameters, _context, _executemany):
        if statement.lstrip().upper().startswith("UPDATE DOCUMENT_SEQUENCES"):
            statements.append(statement)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", record_sql)
    try:
        user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        assert sync_inventory_notifications_for_user(seeded_db, user) == (4, 0)
        assert sync_inventory_notifications_for_user(seeded_db, user) == (0, 0)
    finally:
        event.remove(connection, "before_cursor_execute", record_sql)
    rows = seeded_db.scalars(select(Notification).where(Notification.recipient_user_id == 1, Notification.notification_type == "INVENTORY_AGING")).all()
    assert len(rows) == 4
    assert len({row.notification_no for row in rows}) == 4
    assert len(statements) == 1
    from app.domain.options import OptionSet
    from app.workbench.notifications.automation import resolve_completed_reminders

    seeded_db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒设置", options=[
        {"value": "auto_read_inventory", "label": "1"}]))
    seeded_db.get(Account, order.account_id).status = "SOLD"
    seeded_db.flush()
    assert resolve_completed_reminders(seeded_db, user) == 1
    assert resolve_completed_reminders(seeded_db, user) == 0
    assert [item.entity_id for item in rows if item.read_at] == [str(order.account_id)]


def test_inventory_sync_and_profit_notice_do_not_deadlock(v1_engine):
    from uuid import uuid4
    from sqlalchemy import create_engine, text
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user
    from app.domain.base import Base
    from app.settings.field_definitions.seeds import seed_foundation

    # 独立 schema 与真正独立的事务连接，不能复用 seeded_db 的外层事务连接。
    schema = f"notification_concurrency_{uuid4().hex[:12]}"
    with v1_engine.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(v1_engine.url, connect_args={"options": f"-c search_path={schema},public"})
    try:
        Base.metadata.create_all(engine, checkfirst=False)
        with Session(engine) as setup:
            seed_foundation(setup, actor="pytest", include_example_data=True)
            setup.add_all([User(id=1, username="admin", display_name="admin", password_hash="test", role="ADMIN", owner_scope="ALL"),
                           User(id=10, username="pytest", display_name="pytest", password_hash="test", role="ADMIN", owner_scope="ALL")])
            setup.flush()
            order = create_order(setup, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1, account_snapshot={"game_account": "aging-concurrent"})
            _buy(setup, order)
            setup.get(Account, order.account_id).inventory_entry_at = datetime(2020, 1, 1)
            setup.commit()
        user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        inventory_locked = Event()
        sale_has_sequence = Event()
        sale_inserting = Event()

        def inventory_sync():
            with Session(engine) as session:
                connection = session.connection()
                def before(_conn, _cursor, statement, _params, _context, _many):
                    if statement.lstrip().upper().startswith("UPDATE DOCUMENT_SEQUENCES"):
                        inventory_locked.set()
                        assert sale_has_sequence.wait(5)
                        assert sale_inserting.wait(5)
                event.listen(connection, "before_cursor_execute", before)
                result = sync_inventory_notifications_for_user(session, user)
                session.commit()
                return result

        def profit_notice():
            assert inventory_locked.wait(5)
            with Session(engine) as session:
                def after(_conn, _cursor, statement, _params, _context, _many):
                    if statement.lstrip().upper().startswith("UPDATE DOCUMENT_SEQUENCES"):
                        sale_has_sequence.set()
                def before(_conn, _cursor, statement, _params, _context, _many):
                    if statement.lstrip().upper().startswith("INSERT INTO NOTIFICATIONS"):
                        sale_inserting.set()
                connection = session.connection()
                event.listen(connection, "after_cursor_execute", after)
                event.listen(connection, "before_cursor_execute", before)
                create_notifications(session, notification_type="PROFIT_PENDING", title="分润",
                                     entity_type="order", deliveries=[(1, "concurrent", "待配置")])
                session.commit()
                return True

        with ThreadPoolExecutor(max_workers=2) as pool:
            inventory = pool.submit(inventory_sync)
            profit = pool.submit(profit_notice)
            assert profit.result(timeout=10)
            assert inventory.result(timeout=10) == (1, 0)
        with Session(engine) as session:
            assert sync_inventory_notifications_for_user(session, user) == (0, 0)
            order = create_order(session, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1, account_snapshot={"game_account": "aging-second"})
            _buy(session, order)
            session.get(Account, order.account_id).inventory_entry_at = datetime(2020, 1, 1)
            session.commit()
        def concurrent_sync():
            with Session(engine) as session:
                result = sync_inventory_notifications_for_user(session, user)
                session.commit()
                return result
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(concurrent_sync) for _ in range(2)]
            assert sorted(future.result(timeout=10) for future in futures) == [(0, 0), (1, 0)]
    finally:
        engine.dispose()
        with v1_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


def test_batch_read_marks_only_owned_notifications_and_is_idempotent(seeded_client, seeded_db):
    first = _make_unread(seeded_db, recipient_user_id=1, entity_id="first")
    second = _make_unread(seeded_db, recipient_user_id=1, entity_id="second")
    other = _make_unread(seeded_db, recipient_user_id=2, entity_id="other")
    assert first.read_at is None and second.read_at is None
    # 接口先过滤不可见编号，服务直接收到未知编号时也应忽略。
    assert notification_service.mark_read_batch(seeded_db, [999999], recipient_user_id=2, actor="pytest") == []
    missing = seeded_client.post(
        "/api/notifications/read", json={"ids": [999999], "category": "latest"},
        headers={"X-Dev-User": "admin"},
    )
    assert missing.status_code == 200, missing.text
    assert missing.json()["read_ids"] == []
    payload = {"ids": [first.id, second.id, other.id, 999999], "category": "latest"}
    response = seeded_client.post("/api/notifications/read", json=payload, headers={"X-Dev-User": "admin"})
    assert response.status_code == 200, response.text
    assert set(response.json()["read_ids"]) == {first.id, second.id}
    seeded_db.refresh(first)
    seeded_db.refresh(second)
    seeded_db.refresh(other)
    assert first.read_at is not None and second.read_at is not None
    assert other.read_at is None
    initial_read_at = first.read_at
    repeat = seeded_client.post("/api/notifications/read", json=payload, headers={"X-Dev-User": "admin"})
    assert repeat.status_code == 200, repeat.text
    assert set(repeat.json()["read_ids"]) == {first.id, second.id}
    seeded_db.refresh(first)
    assert first.read_at == initial_read_at
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1)
    older = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    newer = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    notification_service.mark_read_batch(seeded_db, [older.id], recipient_user_id=1, actor="pytest")
    positioned = seeded_client.post("/api/notifications/read", json={"ids": [newer.id], "category": "sale"}, headers={"X-Dev-User": "admin"})
    assert positioned.json()["next_read_id"] == older.id
    assert positioned.json()["read_at"]


def test_concurrent_read_returns_position_after_previous_commit(v1_engine):
    from time import monotonic, sleep
    from uuid import uuid4
    from sqlalchemy import create_engine, text
    from app.domain.base import Base
    from app.settings.field_definitions.seeds import seed_foundation
    from app.workbench.notifications.router import mark_notifications_read
    from app.workbench.notifications.schemas import NotificationReadRequest

    schema = f"notification_read_{uuid4().hex[:12]}"
    with v1_engine.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(v1_engine.url, connect_args={"options": f"-c search_path={schema},public"})
    try:
        Base.metadata.create_all(engine, checkfirst=False)
        with Session(engine, autoflush=False) as setup:
            seed_foundation(setup, actor="pytest", include_example_data=True)
            setup.add(User(id=1, username="admin", display_name="admin", password_hash="test", role="ADMIN", owner_scope="ALL"))
            setup.flush()
            order = create_order(setup, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", owner_id=1)
            older = _make_unread(setup, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
            newer = _make_unread(setup, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
            older_id, newer_id = older.id, newer.id
            setup.commit()

        user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        reached = Event()
        worker_pid = []

        def read_newer():
            with Session(engine) as session:
                connection = session.connection()
                worker_pid.append(connection.exec_driver_sql("select pg_backend_pid()").scalar_one())
                def before(_conn, _cursor, statement, _params, _context, _many):
                    if "for update" in statement.lower() and "users" in statement.lower():
                        reached.set()
                event.listen(connection, "before_cursor_execute", before)
                result = mark_notifications_read(NotificationReadRequest(ids=[newer_id], category="sale"), db=session, user=user)
                session.commit()
                return result

        with Session(engine) as first, ThreadPoolExecutor(max_workers=1) as executor:
            try:
                assert first.scalar(select(User.id).where(User.id == user.id).with_for_update()) == user.id
                pending = executor.submit(read_newer)
                assert reached.wait(10), "并发读取没有尝试获取接收人锁"
                deadline = monotonic() + 10
                with engine.connect() as observer:
                    while monotonic() < deadline:
                        blocked = observer.scalar(text("select cardinality(pg_blocking_pids(:pid))"), {"pid": worker_pid[0]})
                        if blocked:
                            break
                        assert not pending.done(), "并发读取未等待接收人锁"
                        sleep(0.01)
                    else:
                        pytest.fail("没有观察到并发读取等待接收人锁")
                mark_notifications_read(NotificationReadRequest(ids=[older_id], category="sale"), db=first, user=user)
                first.commit()
                result = pending.result(timeout=10)
                assert result.read_ids == [newer_id] and result.next_read_id == older_id
            finally:
                first.rollback()
    finally:
        engine.dispose()
        with v1_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


TODAY = date(2026, 10, 4)

def _buy(seeded_db, order: Order) -> None:
    post_event(
        seeded_db,
        order.id,
        pool_id=1, event_type="BUY",
        amount=Decimal("500"),
        occurred_on=TODAY,
        actor="pytest",
    )


def test_platform_reminder_sync_only_allows_self_in_selected_team(seeded_db, seeded_client, headers, monkeypatch):
    from app.core.errors import PermissionDenied
    from app.shared.team_scope import bind_team, reset_scope
    from app.workbench.notifications import router
    from app.workbench.notifications._writes import add_numbered_notifications

    team = seeded_client.post("/api/teams", headers=headers, json={"name": "提醒工作室"})
    assert team.status_code == 201, team.text
    key = team.json()["id"]
    reset_scope(seeded_db)
    seeded_db.get(User, 1).team_ids = []
    seeded_db.flush()

    def pending(db, user, *, sync):
        sync.rules(db, user.id)
        return add_numbered_notifications(db, user_id=user.id, notification_type="INVENTORY_AGING",
                                          title="库存提醒", entity_type="account", records=[("1", "超期")]), 0

    monkeypatch.setattr(router, "sync_inventory_notifications_for_user", pending)
    result = seeded_client.post("/api/notifications/sync-reminders", headers={**headers, "X-Team-Id": str(key)})
    assert result.status_code == 200, result.text
    assert result.json()["created"] == 1
    reset_scope(seeded_db)
    assert seeded_db.execute(select(Notification.team_id, Notification.recipient_user_id)
                             .where(Notification.team_id == key)).one() == (key, 1)
    other = User(username="outside-recipient", display_name="其他平台账号", role="CUSTOM_SUPER_ADMIN",
                 team_ids=[], password_hash="unused")
    seeded_db.add(other)
    seeded_db.flush()
    other_id = other.id
    actor = CurrentUser.build(id=1, username="admin", roles=["CUSTOM_SUPER_ADMIN"])
    bind_team(seeded_db, key, actor=actor)
    with pytest.raises(PermissionDenied, match="不属于当前工作室"):
        with seeded_db.begin_nested():
            _make_unread(seeded_db, recipient_user_id=other_id)
