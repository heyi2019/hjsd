"""NOTIFY-01 分润提醒开关控制新通知，不改动订单和已有消息。"""
from datetime import date

import pytest

from app.core.errors import Validation

from sqlalchemy import select

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.domain.notifications import Notification
from app.domain.options import OptionSet
from app.domain.users import User
from app.business.profit_allocation.write import set_allocations
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, PROFIT_REMOVED
from app.shared.options.fixed_option_codes import REMINDER_CODE


def test_profit_notification_setting_controls_new_messages_only(seeded_db):
    seller_id = seeded_db.scalar(select(User.id).where(User.username == "seeduser1"))
    recipient_id = seeded_db.scalar(select(User.id).where(User.username == "seeduser2"))
    assert seller_id is not None and recipient_id is not None
    settings = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if settings is None:
        settings = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False, options=[])
        seeded_db.add(settings)
        seeded_db.flush()

    def configure(value: str):
        settings.options = [{"value": "inventory_aging_days", "label": "7"},
                            {"value": "profit_notifications_enabled", "label": value},
                            {"value": "overdue_installments_enabled", "label": "1"}]
        seeded_db.flush()

    def sell_and_allocate(suffix: str):
        order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 4),
                             actor="pytest", account_snapshot={"game_account": f"profit-switch-{suffix}"})
        post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="500", occurred_on=date(2026, 10, 4), actor="pytest")
        post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="800", occurred_on=date(2026, 10, 18),
                   actor="seeduser1", operator_user_ids=[seller_id])
        set_allocations(seeded_db, order.id, items=[{"user_id": recipient_id, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
        return order

    def messages(order):
        return list(seeded_db.scalars(select(Notification).where(Notification.entity_type == "order", Notification.entity_id == order.order_no)).all())

    configure("1")
    before = sell_and_allocate("before")
    original = messages(before)
    assert {item.notification_type for item in original} == {PROFIT_PENDING, PROFIT_ALLOCATED}

    configure("0")
    disabled = sell_and_allocate("disabled")
    assert messages(disabled) == []
    assert {item.id for item in messages(before)} == {item.id for item in original}
    assert all(item.read_at is None for item in messages(before))

    configure("1")
    after = sell_and_allocate("after")
    assert {item.notification_type for item in messages(after)} == {PROFIT_PENDING, PROFIT_ALLOCATED}
    assert messages(disabled) == []

    for stage in ("pending", "allocated", "modified"):
        settings.options = [
            {"value": key, "label": "1" if kind == stage else "0"}
            for kind, key in (("pending", "profit_pending_enabled"), ("allocated", "profit_allocated_enabled"),
                              ("modified", "profit_modified_enabled"))
        ]
        order = sell_and_allocate(stage)
        initial = messages(order)
        assert [item.notification_type for item in initial] == {
            "pending": [PROFIT_PENDING], "allocated": [PROFIT_ALLOCATED], "modified": [],
        }[stage]
        changed = [{"user_id": seller_id, "role": "OWNER", "allocation_rate": "60"}]
        set_allocations(seeded_db, order.id, items=changed, actor="pytest")
        updated = messages(order)
        if stage == "modified":
            assert len(updated) == 2
            assert {(item.recipient_user_id, item.notification_type, item.title) for item in updated} == {
                (seller_id, PROFIT_ALLOCATED, "订单分润已修改"),
                (recipient_id, PROFIT_REMOVED, "订单分润已修改"),
            }
        else:
            assert {item.id for item in updated} == {item.id for item in initial}

        set_allocations(seeded_db, order.id, items=changed, actor="pytest")
        assert {item.id for item in messages(order)} == {item.id for item in updated}

    configure("1")
    settings.options = [*settings.options, {"value": "notify_profit_pending", "label": '{"audience":"users","users":[%s]}' % recipient_id}]
    filtered = sell_and_allocate("filtered")
    assert [item.notification_type for item in messages(filtered)] == [PROFIT_ALLOCATED]

    from app.core.security import CurrentUser
    from app.workbench.notifications.automation import resolve_completed_reminders
    from app.workbench.notifications.query import inbox_page
    settings.options = [*settings.options[:3], {"value": "notify_profit_pending", "label": '{"autoRead":true}'},
                        {"value": "notify_profit_allocated", "label": '{"body":"已分润 {编号}"}'}]
    seeded_db.flush()
    seller = CurrentUser.build(id=seller_id, username="seeduser1", roles=["ADMIN"], owner_scope="ALL")
    assert resolve_completed_reminders(seeded_db, seller) > 0
    assert resolve_completed_reminders(seeded_db, seller) == 0
    recipient = CurrentUser.build(id=recipient_id, username="seeduser2", roles=["ADMIN"], owner_scope="ALL")
    rows, _ = inbox_page(seeded_db, recipient_user_id=recipient_id, category="sale", cursor=None, limit=50, user=recipient)
    row = next(item for item in rows if item.entity_id == filtered.order_no)
    assert row.message == f"已分润 {filtered.order_no}"
    assert row.allocated_order_id == filtered.id
    assert messages(filtered)[0].message != row.message

    configure("false")
    with pytest.raises(Validation, match="业务提醒开关配置无效"):
        sell_and_allocate("invalid")


def test_notification_policy_validation_and_preview():
    from types import SimpleNamespace
    from datetime import datetime
    from app.shared.notification_rules import parse_rule, apply_template

    for raw in ('{"repeat":366}', '{"audience":"users","users":[]}', '{"body":"{密码}"}', '{"enabled":true}'):
        with pytest.raises(Validation):
            parse_rule("profit_pending", raw)
    rule = parse_rule("profit_modified", '{"body":"{编号} {日期} {原文}"}')
    item = SimpleNamespace(notification_type=PROFIT_ALLOCATED, entity_id="HS0001", title="订单分润已修改",
                           message="已更新", created_at=datetime(2026, 10, 4))
    apply_template(item, {"notification_rules": {"profit_modified": rule}})
    assert item.message == "HS0001 2026-10-04 已更新"


def test_combined_recipients_keep_personal_shares_private(seeded_db):
    from app.shared.notification_rules import parse_rule, recipients

    people = seeded_db.scalars(select(User).where(User.is_active).order_by(User.id)).all()
    a, b, c = people[:3]
    import json
    rule = parse_rule("profit_allocated", json.dumps({
        "audience": ["roles", "users"], "roles": [a.role], "users": [b.id, c.id]}))
    assert recipients(seeded_db, rule, {a.id, b.id}) == {a.id, b.id}
    for raw in ('{"audience":[]}', '{"audience":["owner","users"]}', '{"audience":["users","roles"],"users":[1]}'):
        with pytest.raises(Validation):
            parse_rule("inventory", raw)
