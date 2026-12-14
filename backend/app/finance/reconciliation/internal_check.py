"""本期账户自查，按业务日独立汇总有效流水并检查划转配对。"""
from datetime import date

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.finance.balances import account_totals_query
from app.finance.pool_scope import visible_pool_ids
from app.finance.reconciliation_schemas import AccountCheck, InternalCheck
from app.shared.business_period import business_period, period_start_day
from app.shared.order_amounts import business_cashflow_filter


def internal_check(session: Session, user: CurrentUser) -> InternalCheck:
    today = date.today()
    start, end = business_period(today, period_start_day(session))
    ids = select(Pool.id)
    visible = visible_pool_ids(user)
    if visible is not None:
        ids = ids.where(Pool.id.in_(visible))
    ids = select(ids.cte().c.id)
    totals = account_totals_query(ids, as_of=today, period_start=start).subquery()
    transfer = Cashflow.source_type == CashflowSourceType.TRANSFER.value
    valid = (Cashflow.deleted_at.is_(None), business_cashflow_filter())
    # 核对另一侧时允许跨权限范围，仅输出可见侧的异常流水号。
    pairs = select(Cashflow.source_id).where(*valid, transfer).group_by(Cashflow.source_id).having(
        func.count() == 2, func.count(Cashflow.pool_id.distinct()) == 2,
        func.count(Cashflow.direction.distinct()) == 2,
        func.min(Cashflow.amount) == func.max(Cashflow.amount),
        func.min(Cashflow.occurred_on) == func.max(Cashflow.occurred_on),
    ).subquery()
    incoming = Cashflow.direction == Direction.IN.value
    current = Cashflow.occurred_on >= start
    signed = case((incoming, Cashflow.amount), else_=-Cashflow.amount)
    ledger = select(
        Cashflow.pool_id,
        func.sum(signed).filter(~current).label("prior"),
        func.count().filter(current).label("flow_count"),
        func.sum(Cashflow.amount).filter(current, ~transfer, incoming).label("inflow"),
        func.sum(Cashflow.amount).filter(current, ~transfer, ~incoming).label("outflow"),
        func.sum(Cashflow.amount).filter(current, transfer, incoming).label("received"),
        func.sum(Cashflow.amount).filter(current, transfer, ~incoming).label("sent"),
        func.array_agg(Cashflow.flow_no).filter(current, transfer, pairs.c.source_id.is_(None)).label("invalid"),
    ).outerjoin(pairs, pairs.c.source_id == Cashflow.source_id).where(
        *valid, Cashflow.pool_id.in_(ids), Cashflow.occurred_on <= today,
    ).group_by(Cashflow.pool_id).subquery()
    prior_adjustment = select(Reconciliation.pool_id, func.sum(Reconciliation.difference).label("amount")).where(
        Reconciliation.pool_id.in_(ids), Reconciliation.adjust_balance.is_(True),
        Reconciliation.status == ReconciliationStatus.RESOLVED.value, Reconciliation.reconciled_on < start,
    ).group_by(Reconciliation.pool_id).subquery()
    query = select(
        Pool.id, Pool.name, ledger, prior_adjustment.c.amount, totals.c.period_adjustment,
        (totals.c.income - totals.c.expense + totals.c.adjustment).label("balance"),
    ).select_from(Pool).join(totals, totals.c.pool_id == Pool.id).outerjoin(
        ledger, ledger.c.pool_id == Pool.id
    ).outerjoin(prior_adjustment, prior_adjustment.c.pool_id == Pool.id).order_by(Pool.id)
    items = []
    for row in session.execute(query):
        opening = to_money((row.prior or 0) + (row.amount or 0))
        inflow, outflow = to_money(row.inflow or 0), to_money(row.outflow or 0)
        received, sent = to_money(row.received or 0), to_money(row.sent or 0)
        closing = opening + inflow - outflow + received - sent + row.period_adjustment
        items.append(AccountCheck(
            pool_id=row.id, pool_name=row.name, opening=opening, inflow=inflow, outflow=outflow,
            transfer_in=received, transfer_out=sent, adjustment=to_money(row.period_adjustment),
            calculated_balance=closing, system_balance=to_money(row.balance), difference=closing - row.balance,
            flow_count=row.flow_count or 0, invalid_transfer_flows=sorted(row.invalid or []),
            matched=closing == row.balance and not row.invalid,
        ))
    return InternalCheck(start=start, end=end, as_of=today, items=items)
