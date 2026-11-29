"""订单日期、范围和操作人筛选的跨域共享口径。"""
from __future__ import annotations

from datetime import date

from sqlalchemy import case, cast, exists, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, aliased

from app.core.security import CurrentUser
from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.scope import owner_scope_filter


def latest_sale_operator_matches(operator_ids: list[int]):
    """与订单台账展示一致：回收/提号按事件编号，其余按发生日期取最近售出。"""
    sale = aliased(OrderEvent)
    latest_sale_id = (
        select(sale.id)
        .where(sale.order_id == Order.id, sale.event_type == "SELL", sale.is_posted.is_(True))
        .order_by(
            case((Order.order_type.in_(IN_STOCK_ORDER_TYPES), None), else_=sale.occurred_on).desc(),
            sale.id.desc(),
        )
        .limit(1)
        .correlate(Order)
        .scalar_subquery()
    )
    return exists(
        select(OrderEvent.id).where(
            OrderEvent.order_id == Order.id,
            OrderEvent.id == latest_sale_id,
            or_(*(cast(OrderEvent.operator_user_ids, JSONB).contains([operator_id]) for operator_id in operator_ids)),
        )
    )


def mine_order_condition(user_id: int):
    return or_(
        cast(Order.form_extra, JSONB).contains({"business_responsible_ids": [user_id]}),
        latest_sale_operator_matches([user_id]),
    )


def scope_orders(stmt, session: Session, *, user: CurrentUser | None, mine: bool,
                 trade_date_from: date | None, trade_date_to: date | None):
    """订单日期及本人操作/负责人范围，列表与客户筛选共用。"""
    if trade_date_from is not None:
        stmt = stmt.where(Order.trade_date >= trade_date_from)
    if trade_date_to is not None:
        stmt = stmt.where(Order.trade_date <= trade_date_to)
    if mine and user is not None:
        stmt = stmt.where(mine_order_condition(user.id))
    elif user is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    return stmt


def order_customer_ids(session: Session, *, trade_date_from: date | None = None,
                       trade_date_to: date | None = None, user: CurrentUser | None = None, mine: bool = False):
    """返回符合订单范围的关联客户 ID，重复客户只出现一次。"""
    stmt = scope_orders(select(Order.id), session, user=user, mine=mine,
                        trade_date_from=trade_date_from, trade_date_to=trade_date_to).subquery()
    return (select(OrderCustomerRole.customer_id).distinct().select_from(OrderCustomerRole)
            .join(stmt, stmt.c.id == OrderCustomerRole.order_id))
