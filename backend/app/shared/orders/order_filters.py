"""订单日期、范围和操作人筛选的跨域共享口径。"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date

from sqlalchemy import Integer, and_, any_, case, cast, func, not_, or_, select
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.enums import SALE_RETURN_ORDER_TYPES
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.scope import owner_scope_filter


def order_id_target(order_ids: Iterable[int]):
    """单笔使用等值比较，批量查询可在多个条件中复用同一个数组绑定。"""
    ids = order_ids if isinstance(order_ids, list) else list(order_ids)
    return ids[0] if len(ids) == 1 else any_(cast(ids, ARRAY(Integer)))


def order_id_in(column, order_ids: Iterable[int], *, also=None):
    target = order_id_target(order_ids)
    return column == target if also is None else or_(column == target, also == target)


def latest_sale_operator_matches(operator_ids: list[int], *, sale_operators=None):
    """与订单台账展示一致：售出覆盖字段 sell_responsible_ids 优先，
    无覆盖值回退最近售出(SELL)事件的操作人。"""
    # 先选最新有效售出，再判定操作人。直接投影匹配结果，避免按事件编号二次查表。
    operators = cast(OrderEvent.operator_user_ids if sale_operators is None else sale_operators, JSONB)
    event_match = or_(*(operators.contains([uid]) for uid in operator_ids))
    if sale_operators is None:
        event_match = (
            select(event_match)
            .where(OrderEvent.order_id == Order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True))
            .order_by(
                case((Order.order_type.in_(SALE_RETURN_ORDER_TYPES), None), else_=OrderEvent.occurred_on).desc(),
                OrderEvent.id.desc(),
            )
            .limit(1)
            .correlate(Order)
            .scalar_subquery()
        )
    form_extra = cast(Order.form_extra, JSONB)
    has_override = func.coalesce(
        func.jsonb_array_length(form_extra["sell_responsible_ids"]), 0
    ) > 0
    override_match = or_(*(
        form_extra.contains({"sell_responsible_ids": [operator_id]})
        for operator_id in operator_ids
    ))
    return or_(override_match, and_(not_(has_override), func.coalesce(event_match, False)))


def mine_order_condition(user_id: int, *, sale_operators=None):
    return or_(
        cast(Order.form_extra, JSONB).contains({"business_responsible_ids": [user_id]}),
        latest_sale_operator_matches([user_id], sale_operators=sale_operators),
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
    if user is not None:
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
