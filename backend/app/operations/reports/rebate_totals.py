"""报表中的有效返点其中项，按订单汇总。"""
from collections.abc import Iterable
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.money import to_money_or_zero
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.rebate_links import active_rebate_filter


def active_rebate_totals_by_order(session: Session, order_ids: Iterable[int]) -> dict[int, Decimal]:
    ids = list(order_ids)
    if not ids:
        return {}
    rows = session.execute(select(RebateRecord.source_order_id, func.sum(RebateRecord.amount))
        .where(order_id_in(RebateRecord.source_order_id, ids), active_rebate_filter())
        .group_by(RebateRecord.source_order_id))
    return {int(order_id): to_money_or_zero(amount) for order_id, amount in rows}
