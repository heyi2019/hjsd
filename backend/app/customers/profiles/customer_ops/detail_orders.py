from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.shared.scope import owner_scope_filter
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.order import Order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression


def load_customer_orders(session: Session, customer: Any, user: CurrentUser | None):
    """按角色行聚合客户订单，并记录已售订单集合供利润权限过滤。"""
    role_stmt = select(
        OrderCustomerRole.role,
        Order.id,
        Order.order_no,
        Order.order_type,
        Order.status,
        Order.trade_date,
        Order.owner_id,
        recognized_profit_date_expression(),
    ).join(
        Order, Order.id == OrderCustomerRole.order_id
    ).where(OrderCustomerRole.customer_id == customer.id)
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    if scope is not None:
        role_stmt = role_stmt.where(scope)
    role_rows = session.execute(
        role_stmt.order_by(Order.trade_date.desc(), Order.id.desc())
    ).all()
    business_by_order: dict[int, dict[str, Any]] = {}
    sold_ids: set[int] = set()
    for role, order_id, order_no, order_type, status, trade_date, owner_id, sale_date in role_rows:
        if sale_date is not None:
            sold_ids.add(order_id)
        item = business_by_order.setdefault(
            order_id,
            {
                "order_id": order_id,
                "order_no": order_no,
                "order_type": order_type,
                "status": status,
                "trade_date": trade_date,
                "owner_id": owner_id,
                "roles": [],
            },
        )
        if role not in item["roles"]:
            item["roles"].append(role)
    return list(business_by_order.values()), sold_ids
