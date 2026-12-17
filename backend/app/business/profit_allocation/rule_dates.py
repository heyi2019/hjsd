"""仅决定分润规则有效期。报表、工资和分润起算日始终使用各自原有的出库日期。"""
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.order_amounts import order_cashflow_profit_by_order


def in_period(day: date, starts_on: date | None, ends_on: date | None) -> bool:
    """起止日均包含在有效期内，留空的一端不限。"""
    return (starts_on is None or starts_on <= day) and (ends_on is None or day <= ends_on)


@dataclass(frozen=True)
class RuleDate:
    direction: str
    day: date

    def applies_to(self, direction: str) -> bool:
        return direction in ("BOTH", self.direction)


def rule_dates(
    session: Session, sale_dates: dict[int, date], profits: dict[int, Decimal] | None = None,
    *, entry_dates: dict[int, date] | None = None,
) -> dict[int, RuleDate]:
    """已售订单盈利或持平按出库日，亏损按台账入库日。缺入库记录时不套用出库比例。"""
    if profits is None:
        profits = order_cashflow_profit_by_order(session, order_ids=sale_dates)
    dates = {oid: RuleDate("PROFIT", day) for oid, day in sale_dates.items() if profits.get(oid, 0) >= 0}
    losses = sale_dates.keys() - dates.keys()
    if losses and entry_dates is None:
        entries = select(Order.id, Account.inventory_entry_at).join(
            Account, Account.id == Order.account_id,
        ).where(order_id_in(Order.id, losses))
        entry_dates = {oid: entry.date() for oid, entry in session.execute(entries) if entry is not None}
    if entry_dates:
        dates.update({oid: RuleDate("LOSS", entry_dates[oid]) for oid in losses if oid in entry_dates})
    return dates
