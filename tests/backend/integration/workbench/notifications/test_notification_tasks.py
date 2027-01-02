"""API-01 / NOTIFY-01 / NOTIFY-02 已读待办保留及分润、合约办理后的状态。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.business.profit_allocation.notifications import PROFIT_PENDING
from app.core.tokens import build_access_token
from app.domain.options import OptionSet
from app.workbench.notifications.service import mark_read_batch

from integration.workbench.notifications.installment_reminder_data import _user, _schedule, _sync, _notifications
from integration.workbench.notifications.notification_data import _make_unread
from integration.workbench.notifications.profit_notification_data import (
    _uid, _order, _buy, _sell, _set_person_allocations, _notifs,
)


def test_latest_pins_pending_until_allocated_even_after_read(seeded_db, seeded_client, headers, monkeypatch):
    order = _order(seeded_db, "pin")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[1])
    pending, = _notifs(seeded_db, 1, PROFIT_PENDING)
    _make_unread(seeded_db, recipient_user_id=1)

    def latest(**params):
        result = seeded_client.get("/api/notifications/inbox", params={"category": "todo", "limit": 1, **params}, headers=headers)
        assert result.status_code == 200, result.text
        return result.json()

    def duplicate_lookup(*args, **kwargs):
        raise AssertionError("本页已判定的待分润订单不应再查已分配状态")

    with monkeypatch.context() as patch:
        patch.setattr("app.workbench.notifications.tasks.matching_allocation_orders", duplicate_lookup)
        pinned = latest(category="latest")["items"][0]
        assert pinned["id"] == pending.id and pinned["is_pinned"]
        assert not pinned["completed_label"]

    first = latest()
    assert first["items"][0]["id"] == pending.id
    assert first["items"][0]["is_pinned"]
    assert first["next_cursor"] is None  # 非待办不出现在待办页
    mark_read_batch(seeded_db, [pending.id], recipient_user_id=1, actor="pytest")
    assert latest()["items"][0]["id"] == pending.id
    _set_person_allocations(seeded_db, order, [{"user_id": _uid(seeded_db, "seeduser2"), "role": "OWNER", "allocation_rate": "60"}])
    with monkeypatch.context() as patch:
        patch.setattr("app.workbench.notifications.query.page_rows", duplicate_lookup)
        assert latest(limit=10)["items"] == []
    with monkeypatch.context() as patch:
        patch.setattr("app.workbench.notifications.tasks.matching_allocation_orders", duplicate_lookup)
        recent = latest(category="latest", limit=10)["items"]
    assert all(row["id"] != pending.id for row in recent)
    history = seeded_client.get("/api/notifications/inbox", params={"category": "sale"}, headers=headers).json()["items"]
    assert next(item for item in history if item["id"] == pending.id)["completed_label"] == "已分配"


def test_sync_auto_reads_only_visible_settled_periods_once(seeded_db, seeded_client):
    from app.domain.foundation import AuditLog
    from app.domain.users import User

    user = _user()
    operator = seeded_db.get(User, user.id)
    operator.role = "OPERATOR"
    operator.owner_scope = "SELF"
    seeded_db.flush()
    auth = {"Authorization": f"Bearer {build_access_token(user)}"}
    order, first = _schedule(seeded_db, 1, due=date(2000, 1, 1))
    _, partial = _schedule(seeded_db, 2, due=date(2000, 1, 1))
    assert _sync(seeded_db, user) == 2
    first.received_amount = Decimal("70")
    first.waived_amount = Decimal("30")
    partial.received_amount = Decimal("99")
    seeded_db.flush()

    def sync():
        response = seeded_client.post("/api/notifications/sync-reminders", headers=auth)
        assert response.status_code == 200, response.text
        return response.json().get("resolved", 0)

    assert sync() == 0
    seeded_db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒设置", options=[
        {"value": "auto_read_installment", "label": "1"}]))
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [2]}
    seeded_db.flush()
    assert sync() == 0
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [1]}
    seeded_db.flush()
    assert sync() == 1
    assert sync() == 0
    notices = {item.entity_id: item for item in _notifications(seeded_db)}
    assert notices[str(first.id)].read_at is not None and notices[str(partial.id)].read_at is None
    def inbox(category):
        response = seeded_client.get("/api/notifications/inbox", headers=auth, params={"category": category})
        assert response.status_code == 200
        return {item["entity_id"]: item for item in response.json()["items"]}

    assert inbox("contract")[str(first.id)]["completed_label"] == "已结清"
    assert str(first.id) not in inbox("todo")
    assert inbox("latest")[str(first.id)]["completed_label"] == "已结清"
    assert str(partial.id) not in inbox("todo")
    assert inbox("contract")[str(partial.id)]["contract_no"]
    partial.received_amount = partial.due_amount
    seeded_db.flush()
    assert inbox("contract")[str(partial.id)]["completed_label"] == "已收款"
    assert str(partial.id) not in inbox("todo")
    audit = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "REMINDER_AUTO_READ")).one()
    assert audit.after_json["notifications"] == {"INSTALLMENT_OVERDUE": [notices[str(first.id)].notification_no]}


def test_todo_skips_absent_business_types(seeded_db, monkeypatch):
    """仅凭证待办不查询库存、押金或分期，空类型不能放行普通通知。"""
    from app.core.security import CurrentUser
    from app.domain.notifications import Notification
    from app.workbench.notifications.tasks import pending_tasks

    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    base = select(Notification).where(Notification.recipient_user_id == user.id)
    stmt = pending_tasks(seeded_db, user, base, [], {"PROOF_NOTIFY"})
    sql = str(stmt.compile(seeded_db.get_bind())).lower()
    assert "installment_schedules" not in sql and "deposits" not in sql and "stocks" not in sql
    _make_unread(seeded_db, recipient_user_id=1)
    mixed = pending_tasks(seeded_db, user, base, [], {"DEPOSIT_OUTSTANDING", "INSTALLMENT_OVERDUE"})
    sql = str(mixed.compile(seeded_db.get_bind())).lower()
    assert sql.count("from deposits") == 1 and "installment_schedules" not in sql
    inventory = pending_tasks(seeded_db, user, base, [], {"INVENTORY_AGING"})
    assert str(inventory.compile(seeded_db.get_bind())).lower().count("from stocks") == 0
    assert not seeded_db.scalars(pending_tasks(seeded_db, user, base, [], set())).all()
    from app.workbench.notifications import query

    def unexpected_page(*args, **kwargs):
        raise AssertionError("无业务提醒不应查询待办分页")

    for kind in ("PROFIT_ALLOCATED", "PROFIT_REMOVED", "PROOF_CLOSED", "INVENTORY_AGING", "INSTALLMENT_DUE", "INSTALLMENT_OVERDUE"):
        _make_unread(seeded_db, recipient_user_id=1, notification_type=kind)
    monkeypatch.setattr(query, "page_rows", unexpected_page)
    assert query.inbox_page(seeded_db, recipient_user_id=1, category="todo", cursor=None, limit=10, user=user) == ([], None)


def test_page_entity_ids_only_match_canonical_integer_keys():
    """同页混合类型、超长旧键和非规范编号不应扩大跟进关联范围。"""
    from types import SimpleNamespace
    from app.workbench.notifications.tasks import _page_entity_ids

    rows = [SimpleNamespace(notification_type="A", entity_id=value) for value in
            ("1", "1", "01", " 2", "3.0", "４", "bad", "", "2147483648", "9" * 100, "2147483647")]
    rows.append(SimpleNamespace(notification_type="B", entity_id="5"))
    assert _page_entity_ids(rows, {"A"}) == [1, 2147483647]


def test_todo_counts_and_filtered_cursor(seeded_client, seeded_db, headers):
    """待办汇总与独立分页一致，不能跨分类复用游标。"""
    for suffix in ("a1", "a2"):
        order = _order(seeded_db, suffix)
        _buy(seeded_db, order)
        _sell(seeded_db, order, operator_ids=[1])
    endpoint = "/api/notifications/inbox"
    counts = seeded_client.get("/api/notifications/todo-counts", headers=headers)
    assert counts.json() == {"sale": 2, "contract": 0, "funds": 0}
    params = {"category": "todo", "todo_group": "sale", "limit": 1}
    first = seeded_client.get(endpoint, params=params, headers=headers).json()
    assert first["next_cursor"] and len(first["items"]) == 1
    params["cursor"] = first["next_cursor"]
    second = seeded_client.get(endpoint, params=params, headers=headers).json()
    assert second["next_cursor"] is None
    assert first["items"][0]["id"] != second["items"][0]["id"]
    for action, expected in (("pin", 2), ("unpin", 2), ("read", 2), ("delete", 1)):
        result = seeded_client.post("/api/notifications/manage", headers=headers,
                                    json={"action": action, "ids": [first["items"][0]["id"]]})
        assert result.status_code == 200
        assert seeded_client.get("/api/notifications/todo-counts", headers=headers).json()["sale"] == expected
    params["todo_group"] = "contract"
    assert seeded_client.get(endpoint, params=params, headers=headers).status_code == 422
    del params["cursor"]
    assert not seeded_client.get(endpoint, params=params, headers=headers).json()["items"]
    params["category"] = "latest"
    assert seeded_client.get(endpoint, params=params, headers=headers).status_code == 422
