"""列表按当前页参与关系、可见订单和利润核算条件汇总利润。"""
from decimal import Decimal
from functools import cache

from sqlalchemy import Select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.shared.orders.amount_scope import restricted_amount_ids
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.scope import owner_scope_filter


@cache
def _recognized_order():
    # 只复用不带客户、账号和工作室参数的 SQL 条件，不缓存查询结果。
    return recognized_profit_date_expression().is_not(None)


def list_profits(db: Session, links: Select, user: CurrentUser) -> dict[int, Decimal | None]:
    stmt = links.where(_recognized_order()).distinct()
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    pairs = db.execute(stmt).all()
    ids = {order for _, order in pairs}
    restricted = restricted_amount_ids(db, ids, user)
    profits = order_cashflow_profit_by_order(db, order_ids=ids - restricted)
    totals: dict[int, Decimal | None] = {}
    zero = Decimal("0.00")
    for party, order in pairs:
        prior = totals.get(party, zero)
        totals[party] = None if prior is None or order in restricted else prior + profits.get(order, zero)
    return totals
