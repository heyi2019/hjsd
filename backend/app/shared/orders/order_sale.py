"""订单售出日期：与订单台账的售出事件选择口径一致。"""
from collections.abc import Iterable
from datetime import date
from typing import Any

from sqlalchemy import and_, case, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.domain.enums import EventType, SALE_RETURN_ORDER_TYPES, OrderStatus
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_filters import order_id_in


def latest_sale_event(order_type: str, events: Iterable[Any]):
    sales = (event for event in events if event.event_type == EventType.SELL.value)
    if order_type in SALE_RETURN_ORDER_TYPES:
        return max(sales, key=lambda event: event.id, default=None)
    return max(sales, key=lambda event: (event.occurred_on, event.id), default=None)


def sale_event_ordering():
    return (
        case((Order.order_type.in_(SALE_RETURN_ORDER_TYPES), OrderEvent.id), else_=None).desc().nullslast(),
        OrderEvent.occurred_on.desc(),
        OrderEvent.id.desc(),
    )


def sale_period_candidates(stmt, from_date: date | None, to_date: date | None):
    """仅缩小候选订单。保留所有取消单，最终归期仍按整单最后有效事件判断。"""
    if from_date is None and to_date is None:
        return stmt
    sales = select(OrderEvent.order_id).where(
        OrderEvent.event_type == EventType.SELL.value, OrderEvent.is_posted.is_(True),
    ).correlate(None)
    if from_date is not None:
        sales = sales.where(OrderEvent.occurred_on >= from_date)
    if to_date is not None:
        sales = sales.where(OrderEvent.occurred_on <= to_date)
    # 分开取两类编号，避免 OR 让计划按全表估算昂贵的归期表达式。
    # IN 半连接天然去重，取消后仍留有售出事件的订单也只计算一次。
    cancelled = select(Order.id).where(Order.status == OrderStatus.CANCELLED.value).correlate(None)
    return stmt.where(Order.id.in_(sales.union_all(cancelled)))


def with_latest_posted_sale(stmt):
    """先限定候选订单，再按单选取有效售出。无售出记录的订单仍参与后续判断。"""
    return (
        stmt.outerjoin(OrderEvent, and_(
            OrderEvent.order_id == Order.id,
            OrderEvent.event_type == EventType.SELL.value,
            OrderEvent.is_posted.is_(True),
        ))
        .ext(distinct_on(Order.id))
        .order_by(Order.id, *sale_event_ordering())
    )


def latest_posted_sales(*extra_columns):
    """跨期汇总一次选出每单最新售出。日期筛选必须在选定事件之后执行。"""
    return (
        select(OrderEvent.order_id, OrderEvent.occurred_on, *extra_columns)
        .join(Order, Order.id == OrderEvent.order_id)
        .where(OrderEvent.event_type == EventType.SELL.value, OrderEvent.is_posted.is_(True))
        .ext(distinct_on(OrderEvent.order_id))
        .order_by(OrderEvent.order_id, *sale_event_ordering())
        .subquery()
    )


def latest_posted_sale(*columns):
    """取同一笔有效售出的指定字段。回库再售按登记顺序，其他订单按售出日期。"""
    return (
        select(*columns)
        .where(
            OrderEvent.order_id == Order.id,
            OrderEvent.event_type == EventType.SELL.value,
            OrderEvent.is_posted.is_(True),
        )
        .order_by(*sale_event_ordering())
        .limit(1)
        .correlate(Order)
    )


def order_sale_date_expression():
    return latest_posted_sale(OrderEvent.occurred_on).scalar_subquery()


def recognized_sale_date_expression(*, sale_date=None):
    """分润等售出口径使用有效售出日期，回库后原日期仅用于历史记录。"""
    return case((
        Order.status.in_((OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value)),
        order_sale_date_expression() if sale_date is None else sale_date,
    ))


def order_sale_dates(session: Session, order_ids: Iterable[int]) -> dict[int, date]:
    ids = list(order_ids)
    if not ids:
        return {}
    return {
        order_id: sale_date
        for order_id, sale_date in session.execute(
            select(Order.id, order_sale_date_expression()).where(order_id_in(Order.id, ids))
        )
        if sale_date is not None
    }
