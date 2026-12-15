"""规则二调整公司比例时，在规则保存事务内重算历史分润。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.order_amounts import order_cashflow_profit_by_order

from .calculation import calculate_distribution, distribute_by_weight
from .terms import allocatable_profit_for


def rescale_orders(
    session: Session, order_ids: list[int], rule: ProfitAllocationRule, *, profit_rate: Decimal, loss_rate: Decimal,
) -> int:
    """先锁订单再读取人员和利润，遇到并发编辑时拒绝整批变更。"""
    if not order_ids:
        return 0
    orders = select(Order.id).where(Order.id.in_(order_ids)).order_by(Order.id).with_for_update(skip_locked=True)
    if len(session.scalars(orders).all()) != len(order_ids):
        raise Conflict("订单正在更新，请稍后重试", code=ErrorCode.VERSION_CONFLICT)

    allocations = select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id.in_(order_ids),
        ~OrderProfitAllocation.order_id.in_(select(PayrollOrderLock.order_id)),
    ).order_by(OrderProfitAllocation.id)
    grouped = defaultdict(list)
    for item in session.scalars(allocations):
        grouped[item.order_id].append(item)
    profits = order_cashflow_profit_by_order(session, order_ids=grouped)
    count = 0
    for order_id, rows in grouped.items():
        profit = profits.get(order_id, Decimal(0))
        old, new = (rule.loss_rate, loss_rate) if profit < 0 else (rule.profit_rate, profit_rate)
        if old != new and _rescale_staff_shares(rows, profit, old, new):
            count += 1
    return count


def _rescale_staff_shares(
    rows: list[OrderProfitAllocation], profit: Decimal, old_rate: Decimal, new_rate: Decimal,
) -> bool:
    """规则二调整比例时按变更前的有效份额分摊新人员总额，保留人员行及余数接收顺序。"""
    effective, amounts, rates, pending = calculate_distribution(rows, profit, old_rate)
    staff = [row for row in effective if row.user_id is not None]
    if pending or not staff:
        return False
    amount_mode = any(row.allocation_amount for row in staff)
    if old_rate == 100:
        # 此时实际应付为零，沿用上次调到 100% 时保存的权重。
        weights = {row.id: abs(row.allocation_amount) if amount_mode else row.allocation_rate for row in staff}
    else:
        weights = {row.id: abs(amounts[row.id]) if amount_mode else rates[row.id] for row in staff}
    if not any(weights.values()):
        weights = {row.id: rates[row.id] for row in staff}
    if not any(weights.values()):
        weights[max(weights)] = Decimal(1)
    for row in rows:
        if row.user_id is None and row.allocation_type in (None, "COMPANY"):
            row.allocation_rate = new_rate
            row.allocation_amount = Decimal(0)
    if new_rate == 100:
        for row in staff:
            if amount_mode:
                row.allocation_amount = weights[row.id].copy_sign(profit)
                row.allocation_rate = Decimal(0)
            else:
                row.allocation_rate = weights[row.id]
        return True

    shares = distribute_by_weight(allocatable_profit_for(profit, new_rate), weights)
    if not amount_mode:
        percentages = distribute_by_weight(Decimal(100) - new_rate, weights)
        for row in staff:
            row.allocation_rate = percentages[row.id]
        _, actual, _, invalid = calculate_distribution(rows, profit, new_rate)
        if not invalid and all(actual[row.id] == shares[row.id] for row in staff):
            return True

    # 原为固定金额，或两位百分比不能精确表达分币时，保存精确金额。
    for row in staff:
        row.allocation_amount = shares[row.id]
        row.allocation_rate = Decimal(0)
    return True
