"""按盈亏方向匹配分润规则，已结算订单读取工资快照。"""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from datetime import date
from decimal import Decimal
from typing import Iterable

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.orders.order_amounts import order_cashflow_profit
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.profit_allocation import allocation_dates

from .dates import RuleDate, rule_dates
from ..terms import AllocationCandidate, MatchedRule

_RULES_LOCK = 730264812


def lock_rules(session: Session, *, shared: bool = False) -> None:
    name = "pg_advisory_xact_lock_shared" if shared else "pg_advisory_xact_lock"
    session.execute(text(f"SELECT {name}(:key)"), {"key": _RULES_LOCK})


def list_rules(session: Session) -> list[ProfitAllocationRule]:
    stmt = select(ProfitAllocationRule).order_by(ProfitAllocationRule.starts_on.asc().nullsfirst(), ProfitAllocationRule.id)
    return list(session.scalars(stmt))


def _rules_by_date(
    rules: list[ProfitAllocationRule], dates: Iterable[RuleDate],
) -> dict[RuleDate, ProfitAllocationRule]:
    """每个方向只排序本批用到的日期，按规则闭区间定位，空档和未命中的重叠均不影响其他日期。"""
    days_by_direction: dict[str, set[date]] = {}
    for basis in dates:
        days_by_direction.setdefault(basis.direction, set()).add(basis.day)

    matched = {}
    for direction, requested in days_by_direction.items():
        days = sorted(requested)
        for rule in rules:
            if rule.direction not in ("BOTH", direction):
                continue
            start = bisect_left(days, rule.starts_on) if rule.starts_on else 0
            stop = bisect_right(days, rule.ends_on) if rule.ends_on else len(days)
            for index in range(start, stop):
                key = RuleDate(direction, days[index])
                if key in matched:
                    raise Validation("分润规则有效期存在重叠，请先检查设置")
                matched[key] = rule
    return matched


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
    if lock_snapshots is None:
        lock_snapshots = dict(session.execute(select(PayrollOrderLock.order_id, PayrollOrderLock.snapshot)
                                              .where(order_id_in(PayrollOrderLock.order_id, bound))).all())

    # 有绑定且已结算的订单只读快照。其余订单仅在本批范围内计算盈亏和入库日期。
    live = [oid for oid, stored_id in bound.items() if stored_id is None or not lock_snapshots.get(oid)]
    if sale_dates is None:
        sale_dates = allocation_dates(session, live)
    else:
        sale_dates = {oid: sale_dates[oid] for oid in live if oid in sale_dates}
    dates = rule_dates(session, sale_dates, profits, entry_dates=entry_dates) if sale_dates else {}
    by_date = _rules_by_date(rules, dates.values())

    result = {}
    live_rules: dict[int, MatchedRule] = {}
    for oid, stored_id in bound.items():
        snapshot = lock_snapshots.get(oid)
        # 已结算订单和缺售出事件的历史记录沿用原绑定；其他订单不能被旧出库绑定覆盖。
        if stored_id is not None and oid not in sale_dates:
            rule = by_id.get(stored_id)
            if rule is None:
                raise Validation("订单关联的分润规则不存在")
        else:
            basis = dates.get(oid)
            rule = by_date.get(basis) if basis else None
        if rule is None:
            continue
        # 同批未锁薪订单共用不可变规则，历史快照仍按订单独立装配。
        if snapshot is None and rule.id in live_rules:
            result[oid] = live_rules[rule.id]
            continue
        result[oid] = MatchedRule(
            id=rule.id, rule_type=snapshot["rule_type"] if snapshot else rule.rule_type,
            profit_rate=rule.profit_rate, loss_rate=rule.loss_rate,
            snapshot=snapshot,
        )
        if snapshot is None:
            live_rules[rule.id] = result[oid]
    return result


def order_rule_context(
    session: Session, order: Order, *, profit: Decimal | None = None,
) -> tuple[date | None, Decimal, MatchedRule | None]:
    """分润表单读取和保存共用同一利润及规则口径，保留出库日用于展示。"""
    sales = allocation_dates(session, [order.id])
    if profit is None:
        profit = order_cashflow_profit(session, order.id)
    rules = rules_for_orders(session, [order], sale_dates=sales, profits={order.id: profit})
    return sales.get(order.id), profit, rules.get(order.id)
