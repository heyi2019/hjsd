"""API-01 / NOTIFY-01 售出与分润通知闭环。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest
from sqlalchemy import select

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.users import User
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, notify_profit_recipients
from app.shared.notification_writes import create_notifications
from app.workbench.notifications.service import mark_read_batch
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations


def _make_unread(seeded_db, *, recipient_user_id=2, notification_type="SYSTEM", title="测试通知",
                 message="内容", entity_type="rebate", entity_id="RB-1"):
    return create_notifications(
        seeded_db, notification_type=notification_type, title=title, entity_type=entity_type,
        deliveries=[(recipient_user_id, entity_id, message)], actor="pytest",
    )[0]


# 售出与分润通知业务闭环

TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)

def _uid(seeded_db, username: str) -> int:
    user_id = seeded_db.scalar(select(User.id).where(User.username == username))
    assert user_id is not None, f"种子用户 {username} 不存在"
    return int(user_id)

def _account(seeded_db, suffix: str) -> Account:
    acc = Account(
        game_account=f"b6n-{suffix}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        status="WAITING",
        stock_no=f"KU_B6N_{suffix}",
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(acc)
    seeded_db.commit()
    return acc

def _order(seeded_db, suffix: str, *, trade_date: date = TODAY) -> Order:
    return create_order(
        seeded_db,
        order_type="HS",
        trade_date=trade_date,
        actor="pytest",
        account_id=_account(seeded_db, suffix).id,
    )

def _buy(seeded_db, order: Order) -> None:
    post_event(
        seeded_db,
        order.id,
        pool_id=1, event_type="BUY",
        amount=Decimal("500"),
        occurred_on=order.trade_date,
        actor="pytest",
    )

def _sell(seeded_db, order: Order, *, operator_ids=None, actor: str = "seeduser1", sold_on: date = TODAY2) -> None:
    post_event(
        seeded_db,
        order.id,
        pool_id=1, event_type="SELL",
        amount=Decimal("800"),
        occurred_on=sold_on,
        actor=actor,
        operator_user_ids=operator_ids,
    )

def _set_person_allocations(seeded_db, order: Order, items: list[dict]) -> None:
    policy_allocations.set_allocations(seeded_db, order.id, items=items, actor="pytest")

def _notifs(seeded_db, recipient_id: int, ntype: str) -> list[Notification]:
    return list(
        seeded_db.scalars(
            select(Notification).where(
                Notification.recipient_user_id == recipient_id,
                Notification.notification_type == ntype,
            )
        ).all()
    )

def test_sell_completed_notifies_seller_to_allocate(seeded_db):
    """先卖后分润：SELL 闭环提醒本次执行人去录分润，文案含「分润」命中前端过滤。"""
    seller_id = _uid(seeded_db, "seeduser1")
    order = _order(seeded_db, "s1")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[seller_id])

    rows = _notifs(seeded_db, seller_id, PROFIT_PENDING)
    assert len(rows) == 1
    assert "分润" in rows[0].title
    assert rows[0].message == f"你经手的 {order.order_no} 已售出，分润待配置。"
    assert rows[0].entity_type == "order"
    assert rows[0].entity_id == order.order_no
    assert not _notifs(seeded_db, seller_id, PROFIT_ALLOCATED)
    sell_event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    post_event(seeded_db, order.id, event_type="CANCEL", amount="800", occurred_on=TODAY2,
               actor="pytest", offset_event_id=sell_event.id, reason="取消售出")
    assert rows[0].read_at is None
    other_id = _uid(seeded_db, "seeduser2")
    _sell(seeded_db, order, operator_ids=[other_id])
    assert len([row for row in _notifs(seeded_db, seller_id, PROFIT_PENDING) if row.read_at is None]) == 1
    assert len([row for row in _notifs(seeded_db, other_id, PROFIT_PENDING) if row.read_at is None]) == 1

def test_each_sale_notifies_seller_after_previous_notice_is_read(seeded_db):
    """取消售出后再次售出，保留原已读通知并生成新的提醒。"""
    seller_id = _uid(seeded_db, "seeduser1")
    order = _order(seeded_db, "s2")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[seller_id])

    sell_event = seeded_db.scalar(
        select(OrderEvent).where(
            OrderEvent.order_id == order.id,
            OrderEvent.event_type == "SELL",
        )
    )
    assert len(_notifs(seeded_db, seller_id, PROFIT_PENDING)) == 1
    notification = _notifs(seeded_db, seller_id, PROFIT_PENDING)[0]
    mark_read_batch(seeded_db, [notification.id], recipient_user_id=seller_id, actor="pytest")
    assert notification.read_at is not None

    post_event(seeded_db, order.id, event_type="CANCEL", amount="800", occurred_on=TODAY2,
               actor="pytest", offset_event_id=sell_event.id, reason="取消售出")
    _sell(seeded_db, order, operator_ids=[seller_id])
    rows = _notifs(seeded_db, seller_id, PROFIT_PENDING)
    assert len(rows) == 2
    assert notification.read_at is not None
    assert sum(row.read_at is None for row in rows) == 1


@pytest.mark.parametrize(("current_number", "operator_ids"), [(9999, [1]), (9998, [1, 2])])
def test_sale_rolls_back_when_notification_numbers_are_exhausted(v1_engine, app, current_number, operator_ids):
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session
    from app.core.database import get_db
    from app.domain.base import Base
    from app.domain.enums import SequenceKey
    from app.domain.foundation import DocumentSequence
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.seeds import seed_foundation

    schema = f"notification_limit_{uuid4().hex[:12]}"
    with v1_engine.begin() as connection:
        connection.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
    engine = create_engine(v1_engine.url, connect_args={"options": f"-c search_path={schema}"})

    def request_session():
        with Session(bind=engine, autoflush=False) as session:
            try:
                yield session
                session.commit()
            except Exception:
                session.rollback()
                raise

    try:
        Base.metadata.create_all(engine)
        with Session(engine, autoflush=False) as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(id=1, username="admin", display_name="管理员", password_hash="unused", role="ADMIN", owner_scope="ALL"))
            session.add(User(id=2, username="operator", display_name="操作人", password_hash="unused", role="OPERATOR", owner_scope="ALL"))
            session.flush()
            order = _order(session, "number-limit")
            _buy(session, order)
            sequence = session.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == SequenceKey.NOTIFICATION.value))
            sequence.current_value = current_number
            session.commit()
            order_id = order.id
            before_flows = len(session.scalars(select(Cashflow.id).where(Cashflow.order_id == order_id)).all())
        app.dependency_overrides[get_db] = request_session
        with TestClient(app) as client:
            result = client.post(f"/api/orders/{order_id}/events", headers={**{"X-Dev-User": "admin"}, "Idempotency-Key": uuid4().hex}, json={
                "pool_id": 1,
                "event_type": "SELL", "amount": "800", "occurred_on": TODAY2.isoformat(), "operator_user_ids": operator_ids,
            })
        assert result.status_code == 422, result.text
        assert "通知编号已用尽" in result.json()["message"]
        with Session(engine) as session:
            assert session.get(Order, order_id).status == "ACTIVE"
            assert not session.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL")).all()
            assert len(session.scalars(select(Cashflow.id).where(Cashflow.order_id == order_id)).all()) == before_flows
            assert not session.scalars(select(Notification.id)).all()
            sequence = session.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == SequenceKey.NOTIFICATION.value))
            assert sequence.current_value == current_number
    finally:
        app.dependency_overrides.pop(get_db, None)
        engine.dispose()
        with v1_engine.begin() as connection:
            connection.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')

def test_sell_without_operator_ids_falls_back_to_actor(seeded_db):
    """事件未标操作人时，回退到 actor 对应的用户（seeduser3）。"""
    seller_id = _uid(seeded_db, "seeduser3")
    order = _order(seeded_db, "s3")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=None, actor="seeduser3")
    assert len(_notifs(seeded_db, seller_id, PROFIT_PENDING)) == 1

def test_set_allocations_after_completion_notifies_recipients(seeded_db):
    """先卖后分润：SELL 提醒售出人，保存分润后通知利润接收人。"""
    seller_id = _uid(seeded_db, "seeduser1")
    recipient_id = _uid(seeded_db, "seeduser2")
    order = _order(seeded_db, "p1")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[seller_id, recipient_id])

    with pytest.raises(Validation):
        _set_person_allocations(seeded_db, order, [])
    assert _notifs(seeded_db, seller_id, PROFIT_PENDING)[0].read_at is None

    _set_person_allocations(
        seeded_db,
        order,
        [{"user_id": recipient_id, "role": "OWNER", "allocation_rate": "60"}],
    )

    allocated = _notifs(seeded_db, recipient_id, PROFIT_ALLOCATED)
    assert len(allocated) == 1
    assert allocated[0].message == f"{order.order_no} 分润已配置，查看你的分润明细。"
    assert len(_notifs(seeded_db, seller_id, PROFIT_PENDING)) == 1
    assert _notifs(seeded_db, seller_id, PROFIT_PENDING)[0].read_at is None
    assert _notifs(seeded_db, recipient_id, PROFIT_PENDING)[0].read_at is None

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

def test_company_allocation_is_not_notified(seeded_db):
    """公司归属（user_id 为空）不通知，只通知绑定的利润接收人。"""
    recipient_id = _uid(seeded_db, "seeduser2")
    zero_share_id = _uid(seeded_db, "seeduser3")
    order = _order(seeded_db, "p3")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[_uid(seeded_db, "seeduser1")])
    _set_person_allocations(
        seeded_db,
        order,
        [
            {"user_id": zero_share_id, "role": "OWNER", "allocation_rate": "0"},
            {"user_id": recipient_id, "role": "OWNER", "allocation_rate": "60"},
            {"user_id": None, "role": "OWNER", "allocation_rate": "40"},
        ],
    )
    allocated = list(
        seeded_db.scalars(
            select(Notification).where(
                Notification.notification_type == PROFIT_ALLOCATED
            )
        ).all()
    )
    assert len(allocated) == 1
    assert allocated[0].recipient_user_id == recipient_id
    assert not _notifs(seeded_db, zero_share_id, PROFIT_ALLOCATED)
    loss_order = _order(seeded_db, "p3loss")
    post_event(seeded_db, loss_order.id, pool_id=1, event_type="BUY", amount="1000", occurred_on=TODAY, actor="pytest")
    _sell(seeded_db, loss_order, operator_ids=[_uid(seeded_db, "seeduser1")])
    _set_person_allocations(seeded_db, loss_order, [{"user_id": zero_share_id, "role": "OWNER", "allocation_amount": "-100"}])
    assert len(_notifs(seeded_db, zero_share_id, PROFIT_ALLOCATED)) == 1

def test_sell_api_creates_notification_visible_in_seller_inbox(seeded_client, seeded_db):
    """端到端：SELL 端点登记后，售出人工作台未读通知能查到「分润」提醒。"""
    seller_id = _uid(seeded_db, "seeduser1")
    order = _order(seeded_db, "api1")
    _buy(seeded_db, order)

    resp = seeded_client.post(
        f"/api/orders/{order.id}/events",
        json={
                "pool_id": 1,
            "event_type": "SELL",
            "amount": "800",
            "occurred_on": TODAY2.isoformat(),
            "operator_user_ids": [seller_id],
        },
        headers={**{"X-Dev-User": "admin"}, "Idempotency-Key": uuid4().hex},
    )
    assert resp.status_code in (200, 201), resp.text

    seller = CurrentUser.build(
        id=seller_id, username="seeduser1", roles=["OPERATOR"], owner_scope="SELF"
    )
    inbox = seeded_client.get(
        "/api/notifications/inbox",
        params={"category": "latest"},
        headers={"Authorization": f"Bearer {build_access_token(seller)}"},
    )
    assert inbox.status_code == 200, inbox.text
    body = inbox.json()
    assert len(body["items"]) >= 1
    assert any(
        "分润" in (item.get("title", "") + item.get("message", ""))
        for item in body["items"]
    )
    pending = _notifs(seeded_db, seller_id, PROFIT_PENDING)[0]
    pending.message = f"订单 {order.order_no} 已售出完成，请前往配置分润。"
    _make_unread(seeded_db, recipient_user_id=seller_id, notification_type="PROFIT_ALLOCATED",
                 entity_type="order", entity_id=order.order_no,
                 message=f"订单 {order.order_no} 分润配置已保存，请到收益明细查看。")
    _make_unread(seeded_db, recipient_user_id=seller_id, notification_type="OTHER", entity_id="newer")
    filtered = seeded_client.get(
        "/api/notifications/inbox",
        params={"category": "sale", "limit": 10},
        headers={"Authorization": f"Bearer {build_access_token(seller)}"},
    )
    assert filtered.status_code == 200, filtered.text
    messages = {item["notification_type"]: item["message"] for item in filtered.json()["items"]}
    assert messages["PROFIT_PENDING"] == f"你经手的 {order.order_no} 已售出，分润待配置。"
    assert messages["PROFIT_ALLOCATED"] == f"{order.order_no} 分润已配置，查看你的分润明细。"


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
    order = create_order(seeded_db, order_type="HS", trade_date=TODAY, actor="pytest", owner_id=2)
    pending = _make_unread(seeded_db, recipient_user_id=2, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    allocated = _make_unread(seeded_db, recipient_user_id=2, notification_type="PROFIT_ALLOCATED", entity_type="order", entity_id=order.order_no)
    auth = {"Authorization": f"Bearer {build_access_token(CurrentUser.build(id=2, username='seeduser2', roles=['OPERATOR'], owner_scope='SELF'))}"}
    before = seeded_client.get("/api/notifications/inbox", params={"category": "sale"}, headers=auth).json()["items"]
    assert {pending.id, allocated.id}.issubset({item["id"] for item in before})
    # 即使订单未绑定库存，仍能查看可见订单的分润摘要。
    detail = seeded_client.get("/api/notifications/profit-details", params={"ids": pending.id}, headers=auth)
    assert [item["notification_id"] for item in detail.json()] == [pending.id]
    order.owner_id = 1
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


def test_latest_pins_pending_until_allocated_even_after_read(seeded_db, seeded_client, headers):
    order = _order(seeded_db, "pin")
    _buy(seeded_db, order)
    _sell(seeded_db, order, operator_ids=[1])
    pending, = _notifs(seeded_db, 1, PROFIT_PENDING)
    other = _make_unread(seeded_db, recipient_user_id=1)

    def latest(**params):
        result = seeded_client.get("/api/notifications/inbox", params={"category": "latest", "limit": 1, **params}, headers=headers)
        assert result.status_code == 200, result.text
        return result.json()

    first = latest()
    assert first["items"][0]["id"] == pending.id
    assert first["items"][0]["is_pinned"]
    assert latest(cursor=first["next_cursor"])["items"][0]["id"] == other.id
    mark_read_batch(seeded_db, [pending.id], recipient_user_id=1, actor="pytest")
    assert latest()["items"][0]["id"] == pending.id
    _set_person_allocations(seeded_db, order, [{"user_id": _uid(seeded_db, "seeduser2"), "role": "OWNER", "allocation_rate": "60"}])
    assert [item["id"] for item in latest(limit=10)["items"]] == [other.id]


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
