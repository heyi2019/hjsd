"""API-01 / NOTIFY-01 分润变更、幂等、退回与起算日期。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, notify_profit_recipients
from app.domain.notifications import Notification
from app.domain.trade_models.order import OrderEvent
from app.workbench.notifications.service import mark_read_batch

from integration.workbench.notifications.notification_data import _make_unread
from integration.workbench.notifications.profit_notification_data import (
    TODAY2, _uid, _order, _buy, _sell, _set_person_allocations, _notifs,
)


def test_set_allocations_repeat_is_idempotent(seeded_db):
    """重复保存同一分润，接收人只收到一次「已确认」。"""
    recipient_id = _uid(seeded_db, "seeduser2")
    order = _order(seeded_db, "p2")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[_uid(seeded_db, "seeduser1")])
    items = [{"user_id": recipient_id, "role": "OWNER", "allocation_rate": "60"}]
    _set_person_allocations(seeded_db, order, items)
    _set_person_allocations(seeded_db, order, items)
    assert len(_notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)) == 1
    notification = _notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)[0]
    mark_read_batch(seeded_db, [notification.id], recipient_user_id=recipient_id, actor="pytest")
    changed = [{"user_id": recipient_id, "role": "OWNER", "allocation_rate": "50"},
               {"user_id": _uid(seeded_db, "seeduser4"), "role": "OWNER", "allocation_rate": "10"},
               {"user_id": None, "role": "OWNER", "allocation_rate": "40"}]
    _set_person_allocations(seeded_db, order, changed)
    rows = _notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)
    assert len(rows) == 2
    assert sum(row.read_at is None for row in rows) == 1
    assert next(row for row in rows if row.read_at is None).message == f"{order.order_no} 分润已修改，查看最新分润明细。"
    from sqlalchemy import event
    checks = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if "FROM notifications" in statement and "notifications.recipient_user_id" in statement and "notifications.entity_id =" in statement:
            checks.append(statement)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        _set_person_allocations(seeded_db, order, changed)
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert not checks
    assert len(_notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)) == 2

    sell_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    post_event(seeded_db, order.id, event_type="CANCEL", amount="800", occurred_on=TODAY2,
               actor="pytest", offset_event_id=sell_event.id, reason="取消售出")
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount="1100", occurred_on=TODAY2,
               actor="seeduser1", operator_user_ids=[_uid(seeded_db, "seeduser1")])
    _set_person_allocations(seeded_db, order, changed)
    rows = _notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)
    assert len(rows) == 3
    assert sum(row.read_at is None for row in rows) == 2

    replacement_id = _uid(seeded_db, "seeduser3")
    _set_person_allocations(seeded_db, order, [{"user_id": replacement_id, "role": "OWNER", "allocation_rate": "60"}])
    assert sum(row.read_at is None for row in _notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)) == 2
    assert len([row for row in _notifs(seeded_db, replacement_id, PROFIT_ALLOCATED) if row.read_at is None]) == 1
    removed = _notifs(seeded_db, recipient_id, "PROFIT_REMOVED")
    assert len(removed) == 1 and removed[0].read_at is None
    assert removed[0].message == f"{order.order_no} 分润已修改，你在此单的分润份额已取消。"
    _set_person_allocations(seeded_db, order, [{"user_id": replacement_id, "role": "OWNER", "allocation_rate": "60"}])
    assert len(_notifs(seeded_db, recipient_id, "PROFIT_REMOVED")) == 1
    from app.business.profit_allocation.rules.save import save_rule
    from app.business.profit_allocation.rules.matching import list_rules
    current_rule = next(rule for rule in list_rules(seeded_db) if rule.rule_type == "profit_allocation_rule_02")
    save_rule(seeded_db, rule_id=current_rule.id, rule_type="profit_allocation_rule_02", starts_on=date(2026, 10, 1),
              ends_on=date(2026, 12, 31), profit_rate=Decimal("40"), loss_rate=Decimal("50"), actor="pytest")
    save_rule(seeded_db, rule_type="profit_allocation_rule_02", starts_on=date(2027, 1, 1), ends_on=None,
              profit_rate=Decimal("100"), loss_rate=Decimal("50"), actor="pytest")
    zero_order = _order(seeded_db, "p2-zero")
    _buy(seeded_db, zero_order)
    _sell(seeded_db, zero_order, sold_on=date(2027, 1, 1))
    _set_person_allocations(seeded_db, zero_order, [{"user_id": replacement_id, "role": "OWNER", "allocation_rate": "0"},
                                                    {"user_id": None, "role": "OWNER", "allocation_rate": "100"}])
    assert sum(row.read_at is None for row in _notifs(seeded_db, replacement_id, PROFIT_ALLOCATED)) == 1


def test_profit_revision_allocates_notification_numbers_in_one_update(seeded_db):
    from sqlalchemy import event

    recipients = [_uid(seeded_db, "seeduser2"), _uid(seeded_db, "seeduser3")]
    order = _order(seeded_db, "batch-numbers")
    _buy(seeded_db, order)
    _sell(seeded_db, order)
    _set_person_allocations(seeded_db, order, [
        {"user_id": recipients[0], "role": "OWNER", "allocation_rate": "30"},
        {"user_id": recipients[1], "role": "OWNER", "allocation_rate": "30"},
    ])
    updates = []
    def capture(_conn, _cursor, statement, _params, _context, _many):
        if statement.lstrip().upper().startswith("UPDATE DOCUMENT_SEQUENCES"):
            updates.append(statement)
    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert notify_profit_recipients(seeded_db, order, actor="pytest", new_revision=True) == 2
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert len(updates) == 1
    for recipient in recipients:
        rows = _notifs(seeded_db, recipient, PROFIT_ALLOCATED)
        assert len(rows) == 2
        assert all(row.created_by == "pytest" for row in rows)


def test_profit_notification_suspends_amount_after_sale_return(seeded_client, seeded_db):
    order = _order(seeded_db, "returned-notification")
    _buy(seeded_db, order)
    _sell(seeded_db, order)
    notification = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=order.order_no)
    sale = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    post_event(seeded_db, order.id, event_type="CANCEL", amount=Decimal("800"), occurred_on=TODAY2,
               actor="pytest", offset_event_id=sale.id, pool_id=sale.pool_id, reason="退款回库")
    response = seeded_client.get("/api/notifications/profit-details", params={"ids": notification.id}, headers={"X-Dev-User": "admin"})
    assert response.status_code == 200
    detail, = response.json()
    assert detail["allocatable_profit"] is None
    assert detail["allocation_block_reason"] == "订单售出完成后才能配置分润"
    from integration.shared.installment_service_data import _contract
    from app.business.installments.repayments.pay import pay
    post_event(seeded_db, order.id, event_type="SELL", sale_mode="INSTALLMENT", amount=Decimal("900"), occurred_on=TODAY2, actor="pytest")
    contract = _contract(seeded_db, order.id, contract_type="STOCK_SALE", principal="900", down_payment="100", periods=1, per_period="800")
    pay(seeded_db, contract.id, pool_id=1, amount=Decimal("100"), paid_on=TODAY2, period_no=0, actor="pytest")
    detail, = seeded_client.get("/api/notifications/profit-details", params={"ids": notification.id}, headers={"X-Dev-User": "admin"}).json()
    assert detail["allocatable_profit"] is None
    assert detail["allocation_block_reason"] == "分期结束后才能配置分润"
    pay(seeded_db, contract.id, pool_id=1, amount=Decimal("800"), paid_on=TODAY2, period_no=1, actor="pytest")
    detail, = seeded_client.get("/api/notifications/profit-details", params={"ids": notification.id}, headers={"X-Dev-User": "admin"}).json()
    assert detail["allocation_block_reason"] is None
    # 售出收退各 800，再售收 900，买入支出 500；公司比例为 60%。
    assert Decimal(detail["allocatable_profit"]) == Decimal("240")


def test_pending_notification_uses_final_cancellation_for_start_date(seeded_db, seeded_client, headers):
    """退款回库后最终取消且有利润时，台账与原待配置提醒都按取消日判断起算。"""
    from app.finance.cashflow.writes.create import create_cashflow

    order = _order(seeded_db, "final-cancel")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[1], sold_on=date(2026, 10, 17))
    notice, = _notifs(seeded_db, 1, PROFIT_PENDING)
    buy, sale = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id).order_by(OrderEvent.id))
    create_cashflow(seeded_db, pool_id=1, occurred_on=TODAY2, direction="IN", category="OTHER",
                    amount="39.60", actor="pytest", order_id=order.id)
    post_event(seeded_db, order.id, event_type="CANCEL", amount="800", occurred_on=TODAY2,
               actor="pytest", offset_event_id=sale.id, reason="退款回库")
    post_event(seeded_db, order.id, event_type="CANCEL", amount="500", occurred_on=date(2026, 12, 2),
               actor="pytest", offset_event_id=buy.id, reason="退回本金")
    previous = None
    for cutoff, visible in (("2026-12-03", False), ("2026-12-02", True), ("2026-11-01", True), (None, True)):
        response = seeded_client.put("/api/profit-allocation/start-date", headers=headers, json={
            "start_date": cutoff, "expected_start_date": previous,
        })
        assert response.status_code == 200, response.text
        previous = cutoff
        ledger = seeded_client.get("/api/orders", headers=headers, params={"allocation_status": "pending"})
        assert ledger.status_code == 200, ledger.text
        assert (order.id in [row["id"] for row in ledger.json()["items"]]) == visible
        inbox = seeded_client.get("/api/notifications/inbox", headers=headers, params={"category": "latest"})
        assert inbox.status_code == 200, inbox.text
        assert [row["id"] for row in inbox.json()["items"] if row["is_pinned"]] == ([notice.id] if visible else [])
        pending = seeded_client.get("/api/notifications/pending-order", headers=headers)
        assert pending.json()["order_id"] == (order.id if visible else None)


def test_profit_start_date_filters_existing_reminders_and_restores_them_when_cleared(seeded_db, seeded_client, headers):
    from app.domain.options import OptionSet

    order = _order(seeded_db, "start-date")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[1])
    pending, = _notifs(seeded_db, 1, PROFIT_PENDING)
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
    if not setting:
        setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True, options=[], created_by="pytest", updated_by="pytest")
        seeded_db.add(setting)
    setting.options = [*(setting.options or []), {"value": "profit_start_date", "label": "2026-10-19"}]
    seeded_db.flush()
    backdated = _order(seeded_db, "backdated-start-date")
    _buy(seeded_db, backdated)
    _sell(seeded_db, backdated, operator_ids=[1])
    response = seeded_client.get("/api/notifications/inbox", params={"category": "latest"}, headers=headers)
    assert response.status_code == 200, response.text
    assert pending.id not in [item["id"] for item in response.json()["items"]]
    assert all(item["entity_id"] != backdated.order_no for item in response.json()["items"])
    assert seeded_db.get(Notification, pending.id) is not None
    setting.options = [item for item in setting.options if item["value"] != "profit_start_date"]
    seeded_db.flush()
    response = seeded_client.get("/api/notifications/inbox", params={"category": "latest"}, headers=headers)
    assert pending.id in [item["id"] for item in response.json()["items"]]
    assert any(item["entity_id"] == backdated.order_no and item["notification_type"] == "PROFIT_PENDING" for item in response.json()["items"])
