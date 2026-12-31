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

from app.shared.operator_display import employee_names_by_id
from .allocation_audit import allocation_snapshot, record_allocation_change
from ..terms import MatchedRule
from .impact import RuleImpact


def rescale_orders(
    session: Session, impact: RuleImpact, rule: ProfitAllocationRule, *, actor: str, batch: str,
    old_rates: tuple[Decimal | None, Decimal | None],
) -> int:
    """先锁订单再读取人员和利润，遇到并发编辑时拒绝整批变更。"""
    order_ids = impact.used_ids
    if not order_ids:
        return 0
    orders = select(Order.id, Order.order_no).where(Order.id.in_(order_ids)).order_by(Order.id).with_for_update(skip_locked=True)
    numbers = dict(session.execute(orders).all())
    if len(numbers) != len(order_ids):
        raise Conflict("订单正在更新，请稍后重试", code=ErrorCode.VERSION_CONFLICT)

    allocations = select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id.in_(order_ids),
        ~OrderProfitAllocation.order_id.in_(select(PayrollOrderLock.order_id)),
    ).order_by(OrderProfitAllocation.id)
    grouped = defaultdict(list)
    for item in session.scalars(allocations):
        grouped[item.order_id].append(item)
    profits = order_cashflow_profit_by_order(session, order_ids=grouped)
    names = employee_names_by_id(session, {r.user_id for group in grouped.values() for r in group if r.user_id is not None})
    matched = MatchedRule(rule.id, rule.rule_type, rule.profit_rate, rule.loss_rate, None)
    count = 0
    for order_id, rows in grouped.items():
        profit = profits.get(order_id, Decimal(0))
        old, new = (old_rates[1], rule.loss_rate) if profit < 0 else (old_rates[0], rule.profit_rate)
        if old is None or new is None or old == new:
            continue
        # 两侧都从原始权重独立计算，连续改比例时不把上次分币结果作为下一次的权重。
        after = allocation_snapshot(rows, profit, new, matched, names)
        if after["needs_adjustment"] or not any(r.user_id is not None for r in rows):
            continue
        before = allocation_snapshot(rows, profit, old, matched, names)
        record_allocation_change(session, numbers[order_id], actor, before, after, rescale_rule_id=rule.id, batch=batch)
        count += 1
    return count
