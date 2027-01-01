"""API-01 通知创建、分类、排序、分页和工作室隔离。"""
from __future__ import annotations

import base64
import json
from datetime import date, datetime
from unittest.mock import patch

import pytest
from sqlalchemy import select

from app.business.orders.creation.create import create_order
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.users import User
from app.shared.notification_writes import create_notifications
from app.workbench.notifications import query as notification_query, service as notification_service

from integration.workbench.notifications.notification_data import _make_unread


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
    assert [n.id for n in unread] == [b.id, a.id]
    assert unread[0].read_at is None and unread[1].read_at is not None
    assert cursor is None
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]})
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
    assert latest.json()["items"]
    assert seeded_client.get("/api/notifications/inbox", params={"category": "todo"}, headers=headers).json()["items"] == []
    invalid_cursor = base64.urlsafe_b64encode(json.dumps({"category": "latest", "phase": "read", "snapshot": "2026-11-21T00:00:00", "time": "2026-11-21T00:00:00", "id": 1}).encode()).decode()
    invalid = seeded_client.get("/api/notifications/inbox", params={"category": "latest", "cursor": invalid_cursor}, headers=headers)
    assert invalid.status_code == 422
    # 已读完成类消息从最新隐藏，补充普通通知以验证游标。
    _make_unread(seeded_db, recipient_user_id=1)
    _make_unread(seeded_db, recipient_user_id=1)
    latest = seeded_client.get("/api/notifications/inbox", params={"category": "latest", "limit": 1}, headers=headers).json()
    assert latest["next_cursor"]
    crossed = seeded_client.get("/api/notifications/inbox", params={"category": "todo", "cursor": latest["next_cursor"]}, headers=headers)
    assert crossed.status_code == 422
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
    with patch.object(seeded_db, "execute", wraps=seeded_db.execute) as execute:
        next_page, end = notification_query.inbox_page(
            seeded_db, recipient_user_id=2, category="sale", cursor=cursor, limit=2,
        )
        assert execute.call_count == 1
    assert [item.id for item in next_page] == [rows[1].id]
    assert end is None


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


def test_latest_skips_absent_types_without_authorizing_other_recipients(seeded_db):
    """当前接收人没有分润时跳过分润计算，其他人的受限提醒不进入本页。"""
    normal = _make_unread(seeded_db, recipient_user_id=2)
    _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order")
    user = CurrentUser.build(id=2, username="seeduser2", roles=["ADMIN"], owner_scope="ALL")
    with patch.object(notification_query, "_pending_numbers", side_effect=AssertionError("无分润消息")):
        rows, _ = notification_query.inbox_page(seeded_db, recipient_user_id=2, category="latest",
                                                 cursor=None, limit=10, user=user)
    assert [item.id for item in rows] == [normal.id]


def test_personal_pins_paging_hidden_read_and_batch_delete(seeded_db, seeded_client, headers):
    def change(action, *ids):
        return seeded_client.post("/api/notifications/manage", headers=headers, json={"action": action, "ids": ids})

    def latest(**params):
        return seeded_client.get("/api/notifications/inbox", params=params, headers=headers).json()

    first, second, third = [_make_unread(seeded_db, recipient_user_id=1) for _ in range(3)]
    other = _make_unread(seeded_db, recipient_user_id=2)
    assert change("delete", third.id, other.id).status_code == 422
    assert change("pin", second.id).status_code == 200
    assert change("pin", first.id).status_code == 200
    page = latest(limit=1)
    assert page["items"][0]["id"] == first.id
    assert [item["id"] for item in latest(cursor=page["next_cursor"])["items"]] == [second.id, third.id]
    assert change("unpin", first.id).status_code == 200
    assert change("read", first.id, third.id).status_code == 200
    assert all(row["read_at"] for row in latest()["items"] if row["id"] != second.id)
    assert change("delete", first.id, second.id).status_code == 200
    assert [item["id"] for item in latest()["items"]] == [third.id]
    assert seeded_db.get(type(first), first.id) and other.read_at is None
    assert change("pin", first.id).status_code == 422
    assert seeded_client.get("/api/notifications/revision", headers=headers).json()["revision"]

    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]})
    profit = _make_unread(seeded_db, recipient_user_id=1, notification_type=PROFIT_ALLOCATED,
                          entity_type="order", entity_id=order.order_no)
    assert change("read", profit.id).status_code == 200
    assert [item["id"] for item in latest()["items"]] == [third.id]
    assert change("pin", profit.id).status_code == 200
    assert latest()["items"][0]["is_pinned"]
    assert change("unpin", profit.id).status_code == 200
    assert latest(category="sale")["items"][0]["id"] == profit.id
    assert [item["id"] for item in latest()["items"]] == [third.id]
    from app.domain.options import OptionSet
    from app.shared.options.fixed_option_codes import REMINDER_CODE
    settings = seeded_db.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    if settings is None:
        settings = OptionSet(code=REMINDER_CODE, label="业务提醒", group="BUSINESS", editable=False)
        seeded_db.add(settings)
    settings.options = [{"value": "notify_profit_allocated", "label": '{"showRead":true}'},
                        {"value": "profit_allocated_latest_pinned", "label": "1"}]
    seeded_db.flush()
    visible = next(item for item in latest()["items"] if item["id"] == profit.id)
    assert not visible["is_pinned"] and not visible["hide_after_read"]
