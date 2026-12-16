"""列表按当前页参与关系、可见订单和利润核算条件汇总利润。"""
from decimal import Decimal

from sqlalchemy import Select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.scope import owner_scope_filter


def list_profits(db: Session, links: Select, user: CurrentUser) -> dict[int, Decimal]:
    stmt = links.where(recognized_profit_date_expression().is_not(None)).distinct()
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    pairs = db.execute(stmt).all()
    profits = order_cashflow_profit_by_order(db, order_ids={order for _, order in pairs})
    totals: dict[int, Decimal] = {}
    zero = Decimal("0.00")
    for party, order in pairs:
        totals[party] = totals.get(party, zero) + profits.get(order, zero)
    return totals
