"""工作室运营共用日额。普通收支按科目读取，历史冲销仍按原凭证分类。"""
from sqlalchemy import BigInteger, func, literal, select

from app.domain.enums import CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.cashflow_totals import StudioDailyTotal
from app.domain.trade_models.order import Order
from app.finance.shared.cashflow_filters import _apply_cashflow_filters
from app.shared.cashflow_totals import totals_ready
from app.shared.scope import visible_pool_ids

from .studio_scope import effective_studio_category, effective_studio_values


def studio_rows(session, *, user, conditions, occurred_from, occurred_to, pool_ids=None,
                category=None, effective_direction=None):
    """调用方已将选定账户与可见账户取交集。不能把空权限解释为不限账户。"""
    direction, amount = effective_studio_values(include_payroll=False)
    flows = _apply_cashflow_filters(
        select(Cashflow.occurred_on, effective_studio_category().label("category"),
               direction.label("direction"), amount.label("amount"), literal(1).label("entries"))
        .outerjoin(Order, Order.id == Cashflow.order_id).where(*conditions),
        session=session, occurred_from=occurred_from, occurred_to=occurred_to, user=user, pool_ids=pool_ids,
    )
    if not totals_ready(session):
        return flows.subquery()

    daily = StudioDailyTotal
    ordinary = select(daily.day, daily.category, daily.direction, daily.amount, daily.entries).where(daily.entries > 0)
    pools = visible_pool_ids(user) if pool_ids is None else pool_ids
    if pools is not None:
        ordinary = ordinary.where(daily.pool_id.in_(pools))
    if occurred_from is not None:
        ordinary = ordinary.where(daily.day >= occurred_from)
    if occurred_to is not None:
        ordinary = ordinary.where(daily.day <= occurred_to)
    if category is not None:
        ordinary = ordinary.where(daily.category == category)
    if effective_direction is not None:
        ordinary = ordinary.where(daily.direction == effective_direction)
    return flows.where(Cashflow.source_type == CashflowSourceType.REVERSAL.value).union_all(ordinary).subquery()


def studio_totals(session, **filters):
    rows = studio_rows(session, **filters).c
    incoming = rows.direction == Direction.IN.value
    outgoing = rows.direction == Direction.OUT.value
    return select(
        func.coalesce(func.sum(rows.entries), 0).cast(BigInteger).label("flow_count"),
        func.coalesce(func.sum(rows.entries).filter(incoming), 0).cast(BigInteger).label("count_in"),
        func.coalesce(func.sum(rows.entries).filter(outgoing), 0).cast(BigInteger).label("count_out"),
        func.sum(rows.amount).filter(incoming).label("income"),
        func.sum(rows.amount).filter(outgoing).label("expense"),
    ).cte("totals")
