"""列表按当前页参与关系、可见订单和利润核算条件汇总利润。"""
from collections.abc import Iterable
from decimal import Decimal
from functools import cache

from sqlalchemy import Select, case
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.enums import EventType, OrderStatus
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.amount_scope import restricted_amount_ids
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.scope import owner_scope_filter


@cache
def recognized_list_order(*, joined_events: bool = False):
    # 只复用不带客户、账号和工作室参数的 SQL 条件，不缓存查询结果。
    # 客户活动已关联全部事件。累计利润只判断是否存在有效售出，不按具体售出日归期。
    if joined_events:
        posted_sale = (OrderEvent.event_type == EventType.SELL.value) & OrderEvent.is_posted.is_(True)
        # 普通非售出事件只影响互动时间。取消单仍需走完整退出、冲销及回库判断。
        candidate = (Order.status == OrderStatus.CANCELLED.value) | posted_sale
        return case((candidate, recognized_profit_date_expression(
            sale_date=case((posted_sale, OrderEvent.occurred_on)),
        ).is_not(None)), else_=False)
    return recognized_profit_date_expression().is_not(None)


def list_profits(db: Session, links: Select, user: CurrentUser) -> dict[int, Decimal | None]:
    stmt = links.where(recognized_list_order()).distinct()
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return profits_for_visible_pairs(db, db.execute(stmt), user)


def profits_for_visible_pairs(
    db: Session, visible_pairs: Iterable[tuple[int, int]], user: CurrentUser,
) -> dict[int, Decimal | None]:
    """参与方与可核算订单的去重关系已按订单权限过滤，金额权限仍需单独校验。"""
    pairs = list(visible_pairs)
    ids = {order for _, order in pairs}
    restricted = restricted_amount_ids(db, ids, user)
    profits = order_cashflow_profit_by_order(db, order_ids=ids - restricted)
    totals: dict[int, Decimal | None] = {}
    zero = Decimal("0.00")
    for party, order in pairs:
        prior = totals.get(party, zero)
        totals[party] = None if prior is None or order in restricted else prior + profits.get(order, zero)
    return totals
