"""订单售出日期：与订单台账的售出事件选择口径一致。"""
from collections.abc import Iterable
from datetime import date
from typing import Any

from sqlalchemy import case, select
from sqlalchemy.orm import Session

from app.domain.enums import EventType, IN_STOCK_ORDER_TYPES, OrderStatus
from app.domain.trade_models.order import Order, OrderEvent


def latest_sale_event(order_type: str, events: Iterable[Any]):
    sales = (event for event in events if event.event_type == EventType.SELL.value)
    if order_type in IN_STOCK_ORDER_TYPES:
        return max(sales, key=lambda event: event.id, default=None)
    return max(sales, key=lambda event: (event.occurred_on, event.id), default=None)


def order_sale_date_expression():
    """回收/提号按最后登记的售出，其余类型按售出日期取最新事件。"""
    return (
        select(OrderEvent.occurred_on)
        .where(
            OrderEvent.order_id == Order.id,
            OrderEvent.event_type == EventType.SELL.value,
            OrderEvent.is_posted.is_(True),
        )
        .order_by(
            case((Order.order_type.in_(IN_STOCK_ORDER_TYPES), OrderEvent.id), else_=None).desc().nullslast(),
            OrderEvent.occurred_on.desc(),
            OrderEvent.id.desc(),
        )
        .limit(1)
        .correlate(Order)
        .scalar_subquery()
    )


def recognized_sale_date_expression():
    """利润在有效售出期间核算，回库后原售出日期仅用于历史记录。"""
    return case((
        Order.status.in_((OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value)),
        order_sale_date_expression(),
    ))


def order_sale_dates(session: Session, order_ids: Iterable[int]) -> dict[int, date]:
    ids = list(order_ids)
    if not ids:
        return {}
    return {
        order_id: sale_date
        for order_id, sale_date in session.execute(
            select(Order.id, order_sale_date_expression()).where(Order.id.in_(ids))
        )
        if sale_date is not None
    }
