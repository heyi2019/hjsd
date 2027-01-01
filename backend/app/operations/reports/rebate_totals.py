"""报表中的有效返点其中项，按订单汇总。"""
from collections.abc import Iterable
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.money import to_money_or_zero
from app.shared.orders.rebate_postings import posted_rebates


def active_rebate_totals_by_order(session: Session, order_ids: Iterable[int]) -> dict[int, Decimal]:
    totals: dict[int, Decimal] = {}
    for rebate in posted_rebates(session, list(order_ids), totals_only=True):
        key = rebate.source_order_id
        totals[key] = to_money_or_zero(totals.get(key)) + rebate.amount
    return totals
