"""分润规则变更前，按旧、新有效期分别识别受保护订单和待关联订单。"""
from dataclasses import dataclass
from datetime import date

from sqlalchemy import Date, and_, cast, or_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.order_sale import order_sale_date_expression

from .rule_dates import crosses_sale_period, in_period, rule_dates


@dataclass(frozen=True)
class RuleImpact:
    used_ids: list[int]
    unmatched_ids: list[int]
    cross_period_ids: set[int]


def _in_period_filter(column, start: date | None, end: date | None):
    conditions = [column.is_not(None)]
    if start is not None:
        conditions.append(column >= start)
    if end is not None:
        conditions.append(column <= end)
    return and_(*conditions)


def _candidate_orders(current: ProfitAllocationRule | None, starts_on: date | None, ends_on: date | None):
    # 判断盈亏前，两种日期都可能命中。保留原关联，以便保护已锁定和缺失出库记录的订单。
    sale = order_sale_date_expression().label("sold_on")
    entry = cast(Account.inventory_entry_at, Date).label("entered_on")
    candidates = [_in_period_filter(day, starts_on, ends_on) for day in (sale, entry)]
    if current is not None:
        candidates.append(Order.profit_rule_id == current.id)
        candidates.extend(_in_period_filter(day, current.starts_on, current.ends_on) for day in (sale, entry))
    return (
        select(Order.id, Order.profit_rule_id, sale, entry, PayrollOrderLock.id.label("lock_id"))
        .select_from(Order)
        .outerjoin(Account, Account.id == Order.account_id)
        .outerjoin(PayrollOrderLock, PayrollOrderLock.order_id == Order.id)
        .where(or_(*candidates))
    )


def affected_orders(
    session: Session, current: ProfitAllocationRule | None, rule_type: str,
    starts_on: date | None, ends_on: date | None,
) -> RuleImpact:
    rows = session.execute(_candidate_orders(current, starts_on, ends_on)).all()
    sales = {row.id: row.sold_on for row in rows if row.sold_on and row.lock_id is None}
    entries = {row.id: row.entered_on for row in rows if row.entered_on is not None}
    dates = rule_dates(session, sales, entry_dates=entries)
    used, unmatched = [], []
    cross_period_ids = set()
    for row in rows:
        if row.lock_id is not None or row.sold_on is None:
            if current and current.id == row.profit_rule_id and current.rule_type != rule_type:
                raise Validation("该规则已有订单使用，不能更改规则类型")
            continue
        day = dates.get(row.id)
        if day is None:
            continue
        included = in_period(day, starts_on, ends_on)
        if current and in_period(day, current.starts_on, current.ends_on):
            if current.rule_type != rule_type:
                raise Validation("该规则已有订单使用，不能更改规则类型")
            if not included:
                raise Validation("调整后的有效期不能排除已使用该规则的订单")
            used.append(row.id)
            if crosses_sale_period(current, row.sold_on):
                cross_period_ids.add(row.id)
        if included and (current is None or current.id != row.profit_rule_id):
            unmatched.append(row.id)
    return RuleImpact(used_ids=used, unmatched_ids=unmatched, cross_period_ids=cross_period_ids)
