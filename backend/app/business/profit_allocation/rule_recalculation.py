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
from app.shared.orders.order_amounts import order_cashflow_profit_by_order

from .rule_distribution import allocation_copies, original_company_rate, rescale_staff_shares
from .rule_impact import RuleImpact


def rescale_orders(
    session: Session, impact: RuleImpact, rule: ProfitAllocationRule, *, profit_rate: Decimal | None, loss_rate: Decimal | None,
) -> int:
    """先锁订单再读取人员和利润，遇到并发编辑时拒绝整批变更。"""
    order_ids = impact.used_ids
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
        if old is None or new is None or old == new:
            continue
        saved = original_company_rate(rows, old)
        if order_id in impact.manual_rate_ids:
            # 规则二比例随设置生效。仅校验并统计重算结果，保留规则一的比例与人员权重。
            rows = allocation_copies(rows)
        if rescale_staff_shares(rows, profit, saved, new):
            count += 1
    return count
