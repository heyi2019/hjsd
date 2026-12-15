"""按售出日期匹配分润规则，已结算订单读取工资快照。"""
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
from app.shared.order_sale import order_sale_dates

_RULES_LOCK = 730264812


def lock_rules(session: Session, *, shared: bool = False) -> None:
    name = "pg_advisory_xact_lock_shared" if shared else "pg_advisory_xact_lock"
    session.execute(text(f"SELECT {name}(:key)"), {"key": _RULES_LOCK})


def list_rules(session: Session) -> list[ProfitAllocationRule]:
    stmt = select(ProfitAllocationRule).order_by(ProfitAllocationRule.starts_on.asc().nullsfirst(), ProfitAllocationRule.id)
    return list(session.scalars(stmt))


def _contains(rule: ProfitAllocationRule, day: date) -> bool:
    return (rule.starts_on is None or rule.starts_on <= day) and (rule.ends_on is None or day <= rule.ends_on)


def _match_date(rules: list[ProfitAllocationRule], day: date) -> ProfitAllocationRule | None:
    matches = [rule for rule in rules if _contains(rule, day)]
    if len(matches) > 1:
        raise Validation("分润规则有效期存在重叠，请先检查设置")
    return matches[0] if matches else None


def assign_sale_rule(session: Session, order: Order, sale_date: date) -> ProfitAllocationRule | None:
    """售出时固定规则；无匹配规则也允许售出。"""
    lock_rules(session, shared=True)
    rule = _match_date(list_rules(session), sale_date)
    order.profit_rule_id = rule.id if rule else None
    return rule


def rules_for_orders(
    session: Session, orders: Iterable[Order], *, sale_dates: dict[int, date] | None = None,
) -> dict[int, ProfitAllocationRule]:
    orders = list(orders)
    if not orders:
        return {}
    rules = list_rules(session)
    by_id = {rule.id: rule for rule in rules}
    if sale_dates is None:
        sale_dates = order_sale_dates(session, (order.id for order in orders))
    result = {}
    for order in orders:
        if order.profit_rule_id is not None:
            rule = by_id.get(order.profit_rule_id)
            if rule is None:
                raise Validation("订单关联的分润规则不存在")
        else:
            day = sale_dates.get(order.id)
            rule = _match_date(rules, day) if day is not None else None
        if rule is not None:
            result[order.id] = rule
    _apply_payroll_rates(session, result)
    return result


def _apply_payroll_rates(session: Session, rules: dict[int, ProfitAllocationRule]) -> None:
    """仅替换锁定订单的读取结果，不能改写同一期其他订单共享的规则。"""
    ids = [order_id for order_id, rule in rules.items() if rule.rule_type == "profit_allocation_rule_02"]
    if not ids:
        return
    stmt = select(PayrollOrderLock.order_id, PayrollOrderLock.snapshot).where(PayrollOrderLock.order_id.in_(ids))
    for order_id, snapshot in session.execute(stmt):
        if snapshot.get("company_rate") is None:
            continue
        rate = Decimal(snapshot["company_rate"])
        rule = rules[order_id]
        rules[order_id] = ProfitAllocationRule(
            id=rule.id, rule_type=rule.rule_type, starts_on=rule.starts_on, ends_on=rule.ends_on,
            profit_rate=rate, loss_rate=rate,
        )
