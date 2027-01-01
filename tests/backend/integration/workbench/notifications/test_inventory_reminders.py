"""API-01 库存提醒阈值、金额权限、重复提醒与并发同步。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from decimal import Decimal
from threading import Event

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.notification_writes import create_notifications
from app.workbench.notifications import query as notification_query

from integration.workbench.notifications.notification_data import _make_unread

pytestmark = pytest.mark.db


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


def test_inventory_reminder_omits_cost_without_amount_access(seeded_db):
    """仅能查看库存的入库操作人仍收到超期消息，正文不保存未授权金额。"""
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user

    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", form_extra={"business_responsible_ids": [2]},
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

    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", form_extra={"business_responsible_ids": [2]},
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
        for category in ("latest", "inventory", "todo"):
            rows, _ = notification_query.inbox_page(
                seeded_db, recipient_user_id=2, user=user, category=category, limit=10, cursor=None,
            )
            if category == "todo" and "HS9999" in notice.message:
                assert not rows
                continue
            item, = rows
            assert item.id == notice.id and "已超过 7 天" in item.message
            yield item.message

    full = [1, pool.id]
    assert list(read(full)) == [original, original, original]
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

    def page(category):
        return notification_query.inbox_page(seeded_db, recipient_user_id=user.id, user=user, category=category,
                                              cursor=None, limit=10)[0]

    current.read_at = datetime.now()
    seeded_db.flush()
    assert [(item.id, item.inventory_order_id) for item in page("todo")] == [(current.id, order.id)]
    seeded_db.get(Account, order.account_id).status = "SOLD"
    seeded_db.flush()
    assert not page("todo")
    assert any(item.id == current.id for item in page("latest"))
    history = {item.id: item for item in page("inventory")}
    assert history[current.id].completed_label == "已售出"
    assert history[previous.id].inventory_order_id is None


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
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]}, account_snapshot={"game_account": f"aging-boundary-{index}"})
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
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [2]}
    setting.options = [{"value": "inventory_aging_days", "label": "5"}, {"value": "inventory_owner_only", "label": "1"}]
    seeded_db.flush()
    assert inventory.sync_inventory_notifications_for_user(seeded_db, user) == (0, 2)
    setting.options = setting.options[:1]
    seeded_db.flush()
    assert inventory.sync_inventory_notifications_for_user(seeded_db, user) == (1, 0)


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
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]}, account_snapshot={"game_account": "aging-unset"})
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
                             form_extra={"business_responsible_ids": [1]}, account_snapshot={"game_account": f"repeat-{code}"})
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
    from app.workbench.notifications.preferences import manage
    from app.workbench.notifications.query import inbox_page
    removed = messages[ids["TH"]]
    manage(seeded_db, user, [removed.id], "delete")
    assert removed.read_at is not None
    assert sync(seeded_db, user) == (0, 0)
    messages[ids["TH"]].read_at = now - timedelta(days=2) + timedelta(seconds=1)
    seeded_db.flush()
    assert sync(seeded_db, user) == (0, 0)
    messages[ids["TH"]].read_at = now - timedelta(days=2)
    seeded_db.flush()
    assert sync(seeded_db, user) == (1, 0)
    assert sync(seeded_db, user) == (0, 0)
    items, _ = inbox_page(seeded_db, recipient_user_id=user.id, category="inventory", cursor=None, limit=10, user=user)
    replacement, = [item for item in items if item.entity_id == ids["TH"]]
    assert replacement.id != removed.id and replacement.read_at is None


def test_inventory_sync_batches_numbers_and_is_idempotent(seeded_db):
    from app.workbench.notifications.inventory import sync_inventory_notifications_for_user
    for i in range(4):
        order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]}, account_snapshot={"game_account": f"aging-batch-{i}"})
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
            order = create_order(setup, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]}, account_snapshot={"game_account": "aging-concurrent"})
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
            order = create_order(session, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]}, account_snapshot={"game_account": "aging-second"})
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
