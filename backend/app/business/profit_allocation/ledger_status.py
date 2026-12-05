"""台账只将当前规则下可确认的分配记录计为已分润。"""
from collections import defaultdict
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.order_amounts import order_cashflow_profit_by_order
from .calculation import calculate_distribution
from .rules import rules_for_orders
from .terms import company_rate_for_order

AllocationStatus = Literal["pending", "allocated"]


def confirmed_allocation_ids(
    db: Session, orders: list[Order], *, profits: dict[int, Decimal] | None = None,
    rules: dict[int, ProfitAllocationRule] | None = None,
) -> set[int]:
    if not orders:
        return set()
    by_order = defaultdict(list)
    for row in db.scalars(select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id.in_([order.id for order in orders])
    ).order_by(OrderProfitAllocation.id)):
        by_order[row.order_id].append(row)
    if not by_order:
        return set()
    if profits is None:
        profits = order_cashflow_profit_by_order(db, order_ids=by_order)
    if rules is None:
        rules = rules_for_orders(db, [order for order in orders if order.id in by_order])
    confirmed = set()
    for order_id, rows in by_order.items():
        profit = profits.get(order_id, Decimal(0))
        rate = company_rate_for_order(profit, rule=rules.get(order_id), allocations=rows)
        if rate is not None:
            _, _, _, needs_adjustment = calculate_distribution(rows, profit, rate)
            if not needs_adjustment:
                confirmed.add(order_id)
    return confirmed
