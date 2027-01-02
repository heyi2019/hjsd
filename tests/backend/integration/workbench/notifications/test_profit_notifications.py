"""API-01 / NOTIFY-01 售出生成分润提醒与收件人通知。"""
from __future__ import annotations

from uuid import uuid4

import pytest
from sqlalchemy import select

from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.notifications import Notification
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User
from app.workbench.notifications.service import mark_read_batch

from integration.workbench.notifications.notification_data import _make_unread
from integration.workbench.notifications.profit_notification_data import (
    TODAY, TODAY2, _uid, _order, _buy, _sell, _set_person_allocations, _notifs,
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
def test_sale_commits_when_notification_numbers_expand(v1_engine, app, current_number, operator_ids):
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
        assert result.status_code == 201, result.text
        with Session(engine) as session:
            assert session.get(Order, order_id).status == "COMPLETED"
            assert len(session.scalars(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL")).all()) == 1
            assert len(session.scalars(select(Cashflow.id).where(Cashflow.order_id == order_id)).all()) == before_flows + 1
            numbers = session.scalars(select(Notification.notification_no)).all()
            assert set(numbers) == {f"NTF{current_number + i + 1}" for i in range(len(operator_ids))}
            sequence = session.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == SequenceKey.NOTIFICATION.value))
            assert sequence.current_value == current_number + len(operator_ids)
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
