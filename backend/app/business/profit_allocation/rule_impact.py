"""分润规则变更前，按旧、新有效期分别识别受保护订单和待关联订单。"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import Date, and_, cast, or_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.orders.profit_allocation import allocation_date_expression
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_profit_recognition import pending_installment_expression

from .rule_dates import in_period, rule_dates


@dataclass(frozen=True)
class RuleImpact:
    used_ids: list[int]
    unmatched_ids: list[int]
    manual_rate_ids: set[int]


def _in_period_filter(column, start: date | None, end: date | None):
    conditions = [column.is_not(None)]
    if start is not None:
        conditions.append(column >= start)
    if end is not None:
        conditions.append(column <= end)
    return and_(*conditions)


def _candidate_orders(current: ProfitAllocationRule | None, starts_on: date | None, ends_on: date | None):
    # 判断盈亏前，两种日期都可能命中。保留原关联，以便保护已锁定和缺失出库记录的订单。
    sale = allocation_date_expression().label("sold_on")
    entry = cast(Account.inventory_entry_at, Date).label("entered_on")
    candidates = [_in_period_filter(day, starts_on, ends_on) for day in (sale, entry)]
    if current is not None:
        candidates.append(Order.profit_rule_id == current.id)
        candidates.extend(_in_period_filter(day, current.starts_on, current.ends_on) for day in (sale, entry))
    return (
        select(Order.id, Order.status, Order.profit_rule_id, sale, entry, PayrollOrderLock.id.label("lock_id"),
               PayrollOrderLock.snapshot["profit"].as_string().label("locked_profit"))
        .select_from(Order)
        .outerjoin(Account, Account.id == Order.account_id)
        .outerjoin(PayrollOrderLock, PayrollOrderLock.order_id == Order.id)
        .where(or_(*candidates), or_(
            PayrollOrderLock.id.is_not(None),
            and_(Order.status.in_(("COMPLETED", "INSTALLMENT", "CANCELLED")), ~pending_installment_expression()),
        ))
    )


def affected_orders(
    session: Session, current: ProfitAllocationRule | None, rule_type: str,
    starts_on: date | None, ends_on: date | None, *, rules: list[ProfitAllocationRule], direction: str,
) -> RuleImpact:
    rows = session.execute(_candidate_orders(current, starts_on, ends_on)).all()
    sales = {row.id: row.sold_on for row in rows if row.sold_on and row.lock_id is None}
    entries = {row.id: row.entered_on for row in rows if row.entered_on is not None}
    profits = order_cashflow_profit_by_order(session, order_ids=sales) if sales else {}
    dates = rule_dates(session, sales, profits, entry_dates=entries)
    manual_rules = [r for r in rules if r.rule_type == "profit_allocation_rule_01"]
    manual_rate_ids = set()
    used, unmatched = [], []
    for row in rows:
        if row.status == "CANCELLED" and row.lock_id is None and not profits.get(row.id):
            continue
        if row.lock_id is not None or row.sold_on is None:
            if row.locked_profit is not None:
                locked_direction = "LOSS" if Decimal(row.locked_profit) < 0 else "PROFIT"
                if direction not in ("BOTH", locked_direction):
                    continue
            if current and current.id == row.profit_rule_id and current.rule_type != rule_type:
                raise Validation("该规则已有订单使用，不能更改规则类型")
            continue
        basis = dates.get(row.id)
        if not basis or not basis.applies_to(direction):
            continue
        day = basis.day
        included = in_period(day, starts_on, ends_on)
        if current and in_period(day, current.starts_on, current.ends_on):
            if current.rule_type != rule_type:
                raise Validation("该规则已有订单使用，不能更改规则类型")
            if not included:
                raise Validation("调整后的有效期不能排除已使用该规则的订单")
            used.append(row.id)
            # 反向盈亏可能用到规则一，编辑规则二时必须保留逐单配置。
            other_direction = "PROFIT" if basis.direction == "LOSS" else "LOSS"
            other_day = row.sold_on if other_direction == "PROFIT" else row.entered_on
            if other_day and any(r.direction in ("BOTH", other_direction)
                                 and in_period(other_day, r.starts_on, r.ends_on) for r in manual_rules):
                manual_rate_ids.add(row.id)
        if included and (current is None or current.direction != direction or current.id != row.profit_rule_id):
            unmatched.append(row.id)
    return RuleImpact(used_ids=used, unmatched_ids=unmatched, manual_rate_ids=manual_rate_ids)
