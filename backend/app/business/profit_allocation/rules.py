"""按盈亏方向匹配分润规则，已结算订单读取工资快照。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Iterable

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.profit_allocation import allocation_dates

from .rule_dates import RuleDate, in_period, rule_dates
from .terms import AllocationCandidate, MatchedRule, order_profit_of

_RULES_LOCK = 730264812


def lock_rules(session: Session, *, shared: bool = False) -> None:
    name = "pg_advisory_xact_lock_shared" if shared else "pg_advisory_xact_lock"
    session.execute(text(f"SELECT {name}(:key)"), {"key": _RULES_LOCK})


def list_rules(session: Session) -> list[ProfitAllocationRule]:
    stmt = select(ProfitAllocationRule).order_by(ProfitAllocationRule.starts_on.asc().nullsfirst(), ProfitAllocationRule.id)
    return list(session.scalars(stmt))


def _match_date(rules: list[ProfitAllocationRule], basis: RuleDate) -> ProfitAllocationRule | None:
    matches = [rule for rule in rules if basis.applies_to(rule.direction)
               and in_period(basis.day, rule.starts_on, rule.ends_on)]
    if len(matches) > 1:
        raise Validation("分润规则有效期存在重叠，请先检查设置")
    return matches[0] if matches else None


def assign_sale_rule(session: Session, order: Order, sale_date: date) -> MatchedRule | None:
    """售出流水入账后绑定规则；后续收支改变盈亏方向时，读取按当前利润重新匹配。"""
    lock_rules(session, shared=True)
    rule = rules_for_orders(session, [order], sale_dates={order.id: sale_date}).get(order.id)
    order.profit_rule_id = rule.id if rule else None
    return rule


def rules_for_orders(
    session: Session, orders: Iterable[Order | AllocationCandidate], *, sale_dates: dict[int, date] | None = None,
    profits: dict[int, Decimal] | None = None,
    available_rules: list[ProfitAllocationRule] | None = None,
    entry_dates: dict[int, date] | None = None,
    lock_snapshots: dict[int, dict] | None = None,
) -> dict[int, MatchedRule]:
    bound = {order.id: order.profit_rule_id for order in orders}
    if not bound:
        return {}
    rules = list_rules(session) if available_rules is None else available_rules
    by_id = {rule.id: rule for rule in rules}
    if sale_dates is None:
        sale_dates = allocation_dates(session, bound)
    dates = rule_dates(session, sale_dates, profits, entry_dates=entry_dates)
    if lock_snapshots is None:
        lock_snapshots = dict(session.execute(select(PayrollOrderLock.order_id, PayrollOrderLock.snapshot)
                                              .where(order_id_in(PayrollOrderLock.order_id, bound))).all())
    result = {}
    for oid, stored_id in bound.items():
        snapshot = lock_snapshots.get(oid)
        # 已结算订单和缺售出事件的历史记录沿用原绑定；其他订单不能被旧出库绑定覆盖。
        if stored_id is not None and (snapshot or oid not in sale_dates):
            rule = by_id.get(stored_id)
            if rule is None:
                raise Validation("订单关联的分润规则不存在")
        else:
            basis = dates.get(oid)
            rule = _match_date(rules, basis) if basis else None
        if rule is None:
            continue
        result[oid] = MatchedRule(
            id=rule.id, rule_type=snapshot["rule_type"] if snapshot else rule.rule_type,
            profit_rate=rule.profit_rate, loss_rate=rule.loss_rate,
            snapshot=snapshot,
        )
    return result


def order_rule_context(session: Session, order: Order) -> tuple[date | None, Decimal, MatchedRule | None]:
    """分润表单读取和保存共用同一利润及规则口径，保留出库日用于展示。"""
    sales = allocation_dates(session, [order.id])
    profit = order_profit_of(session, order)
    rules = rules_for_orders(session, [order], sale_dates=sales, profits={order.id: profit})
    return sales.get(order.id), profit, rules.get(order.id)
