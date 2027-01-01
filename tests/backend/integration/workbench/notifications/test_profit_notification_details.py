"""API-01 / NOTIFY-01 分润目标、金额摘要与订单权限。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from app.business.orders.creation.create import create_order
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.users import User
from app.workbench.notifications import service as notification_service

from integration.workbench.notifications.notification_data import _make_unread
from integration.workbench.notifications.profit_notification_data import TODAY, _uid, _order, _buy, _sell


def test_pending_profit_target_uses_exact_order_and_owner_scope(seeded_client, seeded_db):
    account = seeded_db.get(User, 2)
    account.role = "OPERATOR"
    account.owner_scope = "SELF"
    account.pool_ids = [1]
    seeded_db.flush()  # 建单会加锁重读负责人，先保存测试账号的范围。
    visible = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [2]}, account_snapshot={"game_account": "visible-aging"})
    hidden = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]})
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
    visible.form_extra = {"business_responsible_ids": [1]}
    seeded_db.flush()
    for path, params in [("/api/notifications/inbox", {"category": "inventory"})]:
        response = seeded_client.get(path, params=params, headers=auth)
        assert response.status_code == 200
        assert not any(row["id"] == item["id"] for row in response.json()["items"])


def test_profit_notification_details_only_returns_visible_owned_notifications(seeded_client, seeded_db):
    admin_id = 1  # X-Dev-User admin
    order = _order(seeded_db, "details")
    _buy(seeded_db, order)
    _sell(seeded_db, order)
    seeded_db.add_all([
        OrderProfitAllocation(order_id=order.id, user_id=1, role="BUYER", allocation_type="BUY", allocation_rate=Decimal("36"), allocation_amount=Decimal("0")),
        OrderProfitAllocation(order_id=order.id, user_id=2, role="SALES", allocation_type="SELL", allocation_rate=Decimal("24"), allocation_amount=Decimal("0")),
    ])
    unrelated = _order(seeded_db, "details-other")
    _buy(seeded_db, unrelated)
    _sell(seeded_db, unrelated)
    seeded_db.add(OrderProfitAllocation(order_id=unrelated.id, user_id=1, role="BUYER", allocation_type="BUY", allocation_rate=Decimal("100"), allocation_amount=Decimal("0")))
    seeded_db.flush()
    mine = _make_unread(seeded_db, recipient_user_id=admin_id, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=order.order_no)
    pending = _make_unread(seeded_db, recipient_user_id=admin_id, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    other = _make_unread(seeded_db, recipient_user_id=_uid(seeded_db, "seeduser2"), notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=order.order_no)
    missing = _make_unread(seeded_db, recipient_user_id=admin_id, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id="NO-SUCH-ORDER")

    response = seeded_client.get("/api/notifications/profit-details", params=[("ids", mine.id), ("ids", other.id), ("ids", missing.id)], headers={"X-Dev-User": "admin"})
    assert response.status_code == 200, response.text
    assert [item["notification_id"] for item in response.json()] == [mine.id]
    assert response.json()[0]["order_no"] == order.order_no
    assert Decimal(response.json()[0]["sale_amount"]) == Decimal("800")
    pending_detail = seeded_client.get("/api/notifications/profit-details", params={"ids": pending.id}, headers={"X-Dev-User": "admin"})
    assert pending_detail.status_code == 200, pending_detail.text
    detail = pending_detail.json()[0]
    ledger = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers={"X-Dev-User": "admin"}).json()
    ledger_order = next(item for item in ledger["items"] if item["id"] == order.id)
    assert Decimal(detail["cost_amount"]) == Decimal(ledger_order["cost_amount"])
    allocation = seeded_client.get(f"/api/orders/{order.id}/profit-allocations", headers={"X-Dev-User": "admin"}).json()
    assert Decimal(detail["allocatable_profit"]) == Decimal(allocation["allocatable_profit"])
    report = seeded_client.get("/api/reports/commission", params={"notification_id": mine.id}, headers={"X-Dev-User": "admin"})
    assert report.status_code == 200, report.text
    groups = report.json()["order_groups"]
    assert [row["order_id"] for row in groups] == [order.id]
    assert [Decimal(row["profit_base"]) for row in groups[0]["orders"]] == [Decimal("108.00"), Decimal("72.00"), Decimal("120.00")]
    assert Decimal(groups[0]["personnel_profit_base"]) == Decimal("180.00")
    denied_other = seeded_client.get("/api/reports/commission", params={"notification_id": other.id}, headers={"X-Dev-User": "admin"})
    assert denied_other.status_code == 404
    employee = seeded_db.get(User, 2)
    employee.role = "EMPLOYEE"
    employee.owner_scope = "ALL"
    seeded_db.flush()
    employee_auth = {"Authorization": f"Bearer {build_access_token(CurrentUser.build(id=2, username='seeduser2', roles=['EMPLOYEE'], owner_scope='ALL'))}"}
    own_report = seeded_client.get("/api/reports/commission", params={"notification_id": other.id, "all_people": "true"}, headers=employee_auth)
    assert own_report.status_code == 200
    assert [row["order_id"] for row in own_report.json()["order_groups"]] == [order.id]
    assert seeded_client.get("/api/reports/commission", headers=employee_auth).status_code == 403
    assert seeded_client.get("/api/reports/commission", params={"notification_id": mine.id}, headers=employee_auth).status_code == 404
    from app.operations.router import commission
    limited = CurrentUser(id=1, username="admin", owner_scope="ALL",
                          permissions=frozenset({"finance.read", "notification.read", "notification.profit"}))
    limited_report = commission(db=seeded_db, user=limited, notification_id=mine.id, from_date=None, to_date=None, mine=False, all_people=False, user_id=None)
    assert [row["user_id"] for row in limited_report["order_groups"][0]["orders"]] == [1]
    assert limited_report["order_groups"][0]["personnel_profit_base"] == Decimal("108.00")
    assert [row["user_id"] for row in limited_report["people"]] == [1]
    scoped_account = seeded_db.get(User, 2)
    scoped_account.role = "OPERATOR"
    scoped_account.owner_scope = "SELF"
    seeded_db.flush()
    scoped = CurrentUser.build(id=2, username="seeduser2", roles=["OPERATOR"], owner_scope="SELF")
    denied = seeded_client.get("/api/notifications/profit-details", params={"ids": other.id}, headers={"Authorization": f"Bearer {build_access_token(scoped)}"})
    assert denied.status_code == 200, denied.text
    assert denied.json() == []
    denied_report = seeded_client.get("/api/reports/commission", params={"notification_id": other.id}, headers={"Authorization": f"Bearer {build_access_token(scoped)}"})
    assert denied_report.status_code == 404


def test_profit_notification_uses_rule_one_company_rate(seeded_client, seeded_db):
    order = _order(seeded_db, "rule-one", trade_date=date(2026, 9, 29))
    _buy(seeded_db, order)
    _sell(seeded_db, order, sold_on=date(2026, 9, 30))
    seeded_db.add(OrderProfitAllocation(order_id=order.id, user_id=None, role="OWNER", allocation_type="COMPANY", allocation_rate=Decimal("25")))
    seeded_db.flush()
    notification = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    response = seeded_client.get("/api/notifications/profit-details", params={"ids": notification.id}, headers={"X-Dev-User": "admin"})
    assert response.status_code == 200, response.text
    assert Decimal(response.json()[0]["allocatable_profit"]) == Decimal("225.00")


def test_profit_notification_does_not_guess_missing_rule_one_company_rate(seeded_client, seeded_db):
    order = _order(seeded_db, "rule-one-unconfigured", trade_date=date(2026, 9, 29))
    _buy(seeded_db, order)
    _sell(seeded_db, order, sold_on=date(2026, 9, 30))
    seeded_db.flush()
    notification = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    response = seeded_client.get("/api/notifications/profit-details", params={"ids": notification.id}, headers={"X-Dev-User": "admin"})
    assert response.status_code == 200, response.text
    assert response.json()[0]["allocatable_profit"] is None


def test_profit_notifications_follow_current_order_scope(seeded_client, seeded_db):
    user = seeded_db.get(User, 2)
    user.role = "OPERATOR"
    user.owner_scope = "SELF"
    seeded_db.flush()  # 建单会加锁重读负责人，先保存测试账号的范围。
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", form_extra={"business_responsible_ids": [2]})
    pending = _make_unread(seeded_db, recipient_user_id=2, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    allocated = _make_unread(seeded_db, recipient_user_id=2, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=order.order_no)
    auth = {"Authorization": f"Bearer {build_access_token(CurrentUser.build(id=2, username='seeduser2', roles=['OPERATOR'], owner_scope='SELF'))}"}
    before = seeded_client.get("/api/notifications/inbox", params={"category": "sale"}, headers=auth).json()["items"]
    assert {pending.id, allocated.id}.issubset({item["id"] for item in before})
    # 即使订单未绑定库存，仍能查看可见订单的分润摘要。
    detail = seeded_client.get("/api/notifications/profit-details", params={"ids": pending.id}, headers=auth)
    assert [item["notification_id"] for item in detail.json()] == [pending.id]
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [1]}
    seeded_db.flush()
    after = seeded_client.get("/api/notifications/inbox", params={"category": "sale"}, headers=auth).json()["items"]
    assert not {pending.id, allocated.id}.intersection({item["id"] for item in after})
    target = seeded_client.get("/api/notifications/pending-order", params={"notification_id": pending.id}, headers=auth).json()
    assert target == {"order_no": None, "order_id": None}
    denied = seeded_client.post("/api/notifications/read", json={"ids": [pending.id], "category": "sale"}, headers=auth)
    assert denied.json()["read_ids"] == []
    seeded_db.refresh(pending)
    assert pending.read_at is None


def test_profit_notification_details_batch_does_not_query_per_order(seeded_client, seeded_db):
    from sqlalchemy import event

    ids = []
    for index in range(3):
        order = _order(seeded_db, f"batch-{index}")
        _buy(seeded_db, order)
        _sell(seeded_db, order)
        seeded_db.add(OrderProfitAllocation(order_id=order.id, user_id=1, role="BUYER", allocation_type="BUY", allocation_rate=Decimal("100"), allocation_amount=Decimal("0")))
        ids.append(_make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=order.order_no).id)
    statements = []
    connection = seeded_db.connection()

    def record(_connection, _cursor, statement, _params, _context, _executemany):
        if statement.lstrip().upper().startswith("SELECT"):
            statements.append(statement)

    event.listen(connection, "before_cursor_execute", record)
    try:
        one = seeded_client.get("/api/notifications/profit-details", params=[("ids", ids[0])], headers={"X-Dev-User": "admin"})
        one_count = len(statements)
        statements.clear()
        many = seeded_client.get("/api/notifications/profit-details", params=[("ids", value) for value in ids], headers={"X-Dev-User": "admin"})
        many_count = len(statements)
    finally:
        event.remove(connection, "before_cursor_execute", record)
    assert one.status_code == many.status_code == 200
    assert len(many.json()) == 3
    assert many_count <= one_count + 1, (one_count, many_count)
    assert not any("from order_customer_roles" in sql.lower() or "from order_counterparty_roles" in sql.lower() for sql in statements)
