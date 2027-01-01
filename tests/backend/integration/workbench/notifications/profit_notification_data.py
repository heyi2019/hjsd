"""分润提醒用的订单事件和分配数据。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import select

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.users import User


TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)


def _uid(seeded_db, username: str) -> int:
    user_id = seeded_db.scalar(select(User.id).where(User.username == username))
    assert user_id is not None, f"种子用户 {username} 不存在"
    return int(user_id)


def _account(seeded_db, suffix: str) -> Account:
    acc = Account(
        game_account=f"b6n-{suffix}",
        pending_order_type="HS",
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
        form_extra={"business_responsible_ids": [1]}, order_type="HS",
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
