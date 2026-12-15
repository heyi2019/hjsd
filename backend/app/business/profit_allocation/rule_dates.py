"""仅决定分润规则有效期。报表、工资和分润起算日始终使用各自原有的出库日期。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.order_amounts import order_cashflow_profit_by_order


def in_period(day: date, starts_on: date | None, ends_on: date | None) -> bool:
    """起止日均包含在有效期内，留空的一端不限。"""
    return (starts_on is None or starts_on <= day) and (ends_on is None or day <= ends_on)


def crosses_sale_period(rule: ProfitAllocationRule, sale: date | None) -> bool:
    """已按入库日期匹配规则二，且出库日期落在该有效期之外。"""
    return (rule.rule_type == "profit_allocation_rule_02" and sale is not None
            and not in_period(sale, rule.starts_on, rule.ends_on))


def rule_dates(
    session: Session, sale_dates: dict[int, date], profits: dict[int, Decimal] | None = None,
    *, entry_dates: dict[int, date] | None = None,
) -> dict[int, date]:
    """已售订单盈利或持平按出库日，亏损按台账入库日。缺入库记录时不套用出库比例。"""
    if profits is None:
        profits = order_cashflow_profit_by_order(session, order_ids=sale_dates)
    dates = {oid: day for oid, day in sale_dates.items() if profits.get(oid, 0) >= 0}
    losses = sale_dates.keys() - dates.keys()
    if losses and entry_dates is None:
        entries = select(Order.id, Account.inventory_entry_at).join(
            Account, Account.id == Order.account_id,
        ).where(Order.id.in_(losses))
        entry_dates = {oid: entry.date() for oid, entry in session.execute(entries) if entry is not None}
    if entry_dates:
        dates.update({oid: entry_dates[oid] for oid in losses if oid in entry_dates})
    return dates
