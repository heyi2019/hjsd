"""工资结算时固化订单整单分润及其计算配置。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.profit_allocation.rule_distribution import distribution_for_rule
from app.business.profit_allocation.rules import rules_for_orders
from app.business.profit_allocation.terms import company_rate_for_order
from app.core.errors import Validation
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_sale import order_sale_dates


def lock_orders(session: Session, order_ids: list[int], *, month, actor: str) -> None:
    if not order_ids:
        return
    orders = list(session.scalars(select(Order).where(Order.id.in_(order_ids)).order_by(Order.id).with_for_update()))
    existing = {row.order_id for row in session.scalars(select(PayrollOrderLock).where(PayrollOrderLock.order_id.in_(order_ids)))}
    profits = order_cashflow_profit_by_order(session, order_ids=order_ids)
    rules = rules_for_orders(session, orders, sale_dates=order_sale_dates(session, order_ids), profits=profits)
    rows_by_order = defaultdict(list)
    for row in session.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id.in_(order_ids)).order_by(OrderProfitAllocation.id)):
        rows_by_order[row.order_id].append(row)
    for order in orders:
        if order.id in existing:
            continue
        rows = rows_by_order[order.id]
        profit = profits.get(order.id, Decimal("0.00"))
        rule = rules.get(order.id)
        rate = company_rate_for_order(profit, rule=rule, allocations=rows)
        rows, amounts, rates, pending = distribution_for_rule(rows, profit, rate, rule)
        if not rows or rate is None or pending:
            raise Validation("存在未配置或待调整的分润，请先处理")
        by_user = defaultdict(lambda: Decimal("0.00"))
        for row in rows:
            if row.user_id is not None:
                by_user[row.user_id] += amounts[row.id]
        order.profit_rule_id = rule.id
        snapshot = {
            "profit": str(profit), "rule_type": rule.rule_type,
            "profit_rate": str(rule.profit_rate) if rule.profit_rate is not None else None,
            "loss_rate": str(rule.loss_rate) if rule.loss_rate is not None else None,
            "company_rate": str(rate), "amounts": {str(k): str(v) for k, v in by_user.items()},
            "row_amounts": {str(k): str(v) for k, v in amounts.items()},
            "row_rates": {str(k): str(v) for k, v in rates.items()},
            "rows": [{"id": row.id, "user_id": row.user_id, "role": row.role,
                      "allocation_type": row.allocation_type, "allocation_rate": str(row.allocation_rate),
                      "allocation_amount": str(row.allocation_amount)} for row in rows],
        }
        session.add(PayrollOrderLock(order_id=order.id, month=month, snapshot=snapshot,
                                     created_by=actor, updated_by=actor))
    session.flush()
