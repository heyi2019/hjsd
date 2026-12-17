"""customers.counterparty_detail：合作方详情中的经营汇总与成单明细。"""
from __future__ import annotations

from collections import OrderedDict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.enums import OrderStatus
from app.domain.parties import OrderCounterpartyRole
from app.domain.trade_models.order import Order
from app.shared.orders.amount_scope import restricted_amount_ids
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.scope import owner_scope_filter

from .counterparties import get_counterparty


def get_counterparty_detail(session: Session, counterparty_id: int, user: CurrentUser | None = None) -> dict[str, Any]:
    """按合作方历史参与关系汇总订单数、利润和成单明细。"""
    counterparty = get_counterparty(session, counterparty_id)
    stmt = (
        select(
            OrderCounterpartyRole.role,
            Order.id,
            Order.order_no,
            Order.order_type,
            Order.status,
            Order.trade_date,
            recognized_profit_date_expression(),
        )
        .join(Order, Order.id == OrderCounterpartyRole.order_id)
        .where(OrderCounterpartyRole.counterparty_id == counterparty.id)
    )
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    if scope is not None:
        stmt = stmt.where(scope)
    rows = session.execute(stmt.order_by(Order.trade_date.desc(), Order.id.desc())).all()

    orders_by_id: OrderedDict[int, dict[str, Any]] = OrderedDict()
    sold_ids: set[int] = set()
    for role, order_id, order_no, order_type, status, trade_date, sale_date in rows:
        if sale_date is not None:
            sold_ids.add(order_id)
        item = orders_by_id.setdefault(
            order_id,
            {
                "order_id": order_id,
                "order_no": order_no,
                "order_type": order_type,
                "status": status,
                "trade_date": trade_date,
                "roles": [],
            },
        )
        if role not in item["roles"]:
            item["roles"].append(role)

    orders = list(orders_by_id.values())
    restricted = restricted_amount_ids(session, sold_ids, user)
    profits = order_cashflow_profit_by_order(session, order_ids=sold_ids - restricted)
    for item in orders:
        item["profit"] = None if item["order_id"] in restricted else profits.get(item["order_id"], 0)
        item["profit_recognized"] = item["order_id"] in sold_ids

    return {
        "overview": {
            "order_count": len(orders),
            "active_order_count": sum(
                item["status"] in {OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value}
                for item in orders
            ),
            "completed_order_count": sum(
                item["status"] == OrderStatus.COMPLETED.value for item in orders
            ),
            "cumulative_profit": None if restricted else sum(profits.values(), 0),
        },
        "orders": orders,
    }
