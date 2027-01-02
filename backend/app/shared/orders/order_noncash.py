"""订单利润凭证校验及分期回收非现金收支。"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import EventType
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_filters import order_id_in, order_id_target
from app.shared.orders.rebate_postings import validate_rebate_postings

ZERO = Decimal("0.00")


@dataclass(slots=True)
class NoncashTotals:
    """同一订单的非现金收支。回收估值只计入原单，回收成本只计入新单。"""
    recovery_income: Decimal = ZERO
    recovery_cost: Decimal = ZERO


def _recovery_events():
    return select(OrderEvent.order_id.label("new_id"), Installment.order_id.label("original_id"), OrderEvent.amount).outerjoin(
        Installment, Installment.inst_no == OrderEvent.source_id,
    ).where(OrderEvent.source_type == "INSTALLMENT_RECOVERY",
            OrderEvent.event_type == EventType.BUY.value, OrderEvent.is_posted.is_(True))


def has_recovery_cost():
    """取消归期与非现金成本汇总共用已过账的回收入库事件。"""
    return _recovery_events().where(
        OrderEvent.order_id == Order.id, OrderEvent.amount > 0,
    ).correlate(Order).exists()


def may_have_noncash(order_ids: list[int]):
    """整批只探测一次非现金来源。返点凭证和回收合约均须核验。"""
    return noncash_exists_for_target(order_id_target(order_ids))


def recovery_exists_for_target(target):
    """仅探测已入账回收，原单和新单任一命中都必须核算。"""
    return _recovery_events().where(
        (OrderEvent.order_id == target) | (Installment.order_id == target)
    ).exists()


def rebate_exists_for_target(target):
    return select(RebateRecord.id).where(RebateRecord.source_order_id == target).exists()


def noncash_exists_for_target(target):
    return (
        rebate_exists_for_target(target)
        | select(Installment.id).where(Installment.order_id == target).exists()
        | select(OrderEvent.id).where(
            OrderEvent.order_id == target, OrderEvent.source_type == "INSTALLMENT_RECOVERY",
        ).exists()
    )


def noncash_candidate_ids():
    """需要核对返点证据或分期回收的订单，涵盖回收两端。"""
    recovery = _recovery_events().cte()
    return select(RebateRecord.source_order_id).union_all(
        select(recovery.c.new_id), select(recovery.c.original_id),
    )


def noncash_totals_by_order(
    session: Session, *, order_ids: list[int] | None = None,
    from_date: date | None = None, to_date: date | None = None,
    rebate_totals: dict[int, Decimal] | None = None,
) -> dict[int, NoncashTotals]:
    """返点按登记日核验，回收两端按同一入库日归期，分别限制订单范围。"""
    if order_ids is not None and not order_ids:
        return {}
    totals: dict[int, NoncashTotals] = defaultdict(NoncashTotals)
    validate_rebate_postings(session, order_ids, from_date, to_date, rebate_totals=rebate_totals)

    # 合约编号唯一。即使历史合约缺失，新单仍按已入账回收事件计入成本。
    stmt = _recovery_events()
    if order_ids is not None:
        stmt = stmt.where(order_id_in(OrderEvent.order_id, order_ids, also=Installment.order_id))
    if from_date is not None:
        stmt = stmt.where(OrderEvent.occurred_on >= from_date)
    if to_date is not None:
        stmt = stmt.where(OrderEvent.occurred_on <= to_date)
    scope = None
    for new_id, original_id, amount in session.execute(stmt):
        if order_ids is not None and scope is None:
            scope = set(order_ids)
        if scope is None or new_id in scope:
            totals[new_id].recovery_cost += amount
        if original_id is not None and (scope is None or original_id in scope):
            totals[original_id].recovery_income += amount
    return dict(totals)
