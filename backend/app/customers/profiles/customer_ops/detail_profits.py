from __future__ import annotations

from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.shared.orders.amount_scope import restricted_amount_ids
from app.shared.orders.order_amounts import order_cashflow_profit_by_order


def attach_order_profits(
    session: Session, orders: list[dict[str, Any]], sold_ids: set[int], user: CurrentUser | None,
) -> tuple[Decimal, Any]:
    """按金额可见范围附订单利润，并返回累计利润与受限标记。"""
    restricted = restricted_amount_ids(session, sold_ids, user)
    visible = sold_ids - restricted
    profits = order_cashflow_profit_by_order(session, order_ids=visible)
    for item in orders:
        item["profit"] = to_money(profits.get(item["order_id"], Decimal("0.00"))) if item["order_id"] in visible else None
    return sum(profits.values(), Decimal("0.00")), restricted
