"""本期账户自查，按业务日独立汇总有效流水并检查划转配对。"""
from datetime import date

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.finance.overview.balances import account_totals_query
from app.shared.scope import visible_pool_ids
from app.finance.reconciliation.reconciliation_schemas import AccountCheck, InternalCheck
from app.shared.business_period import business_period
from app.finance.overview.daily_rollup import daily_settings
from .check_days import check_totals, large_backlog
from app.shared.orders.order_amounts import business_cashflow_filter


def internal_check(session: Session, user: CurrentUser) -> InternalCheck:
    today = date.today()
    first_day, use_daily = daily_settings(session, require_checks=True)
    start, end = business_period(today, first_day)
    visible = visible_pool_ids(user)
    transfer = Cashflow.source_type == CashflowSourceType.TRANSFER.value
    valid = (Cashflow.deleted_at.is_(None), business_cashflow_filter())
    # 核对另一侧时允许跨权限范围，仅输出可见侧的异常流水号。
    # 只有当期可见划转需要配对，避免历史流水逐笔联接配对结果。
    transfers = select(Cashflow.pool_id, Cashflow.flow_no, Cashflow.source_id).where(
        *valid, transfer, Cashflow.occurred_on.between(start, today),
    )
    if visible is not None:
        transfers = transfers.where(Cashflow.pool_id.in_(visible))
    candidates = transfers.cte("check_transfers")
    sources = select(candidates.c.source_id).where(
        candidates.c.source_id.op("!~")(r"^$|^[[:space:]]|[[:space:]]$"),
    )
    # 与查账详情一致，按原编号核对全部候选。已删除的额外记录影响配对，不计入余额。
    pairs = select(Cashflow.source_id).where(
        transfer, Cashflow.source_id.in_(sources),
    ).group_by(Cashflow.source_id).having(
        func.count() == 2, func.count().filter(*valid) == 2,
        func.count(Cashflow.pool_id.distinct()) == 2,
        func.count(Cashflow.direction.distinct()) == 2,
        func.min(Cashflow.amount) == func.max(Cashflow.amount),
        func.min(Cashflow.occurred_on) == func.max(Cashflow.occurred_on),
    ).subquery()
    invalid = select(
        candidates.c.pool_id, func.array_agg(candidates.c.flow_no).label("invalid"),
    ).select_from(candidates).outerjoin(
        pairs, pairs.c.source_id == candidates.c.source_id,
    ).where(pairs.c.source_id.is_(None)).group_by(candidates.c.pool_id).subquery()

    incoming = Cashflow.direction == Direction.IN.value
    current = Cashflow.occurred_on >= start
    signed = case((incoming, Cashflow.amount), else_=-Cashflow.amount)
    ledger = (
        func.sum(signed).filter(~current).label("prior"),
        func.count().filter(current).label("flow_count"),
        func.sum(Cashflow.amount).filter(current, ~transfer, incoming).label("inflow"),
        func.sum(Cashflow.amount).filter(current, ~transfer, ~incoming).label("outflow"),
        func.sum(Cashflow.amount).filter(current, transfer, incoming).label("received"),
        func.sum(Cashflow.amount).filter(current, transfer, ~incoming).label("sent"),
    )
    totals = account_totals_query(
        visible, as_of=today, period_start=start, ledger_columns=() if use_daily else ledger, use_daily=use_daily,
    ).subquery()
    raw = totals
    if use_daily:
        if large_backlog(session, visible, today):
            # 大批导入时只扫一次流水，仍独立于余额侧日额。
            check = select(Cashflow.pool_id, *ledger).where(*valid, Cashflow.occurred_on <= today)
            if visible is not None:
                check = check.where(Cashflow.pool_id.in_(visible))
            raw = check.group_by(Cashflow.pool_id).subquery()
        else:
            raw = check_totals(visible, start, today)
    query = select(
        Pool.id, Pool.name, *(raw.c[col.key] for col in ledger), invalid.c.invalid,
        totals.c.opening_adjustment, totals.c.period_adjustment,
        (totals.c.income - totals.c.expense + totals.c.adjustment).label("balance"),
    ).select_from(Pool).join(totals, totals.c.pool_id == Pool.id).outerjoin(
        invalid, invalid.c.pool_id == Pool.id,
    ).order_by(Pool.id)
    if use_daily:
        query = query.outerjoin(raw, raw.c.pool_id == Pool.id)
    items = []
    for row in session.execute(query):
        opening = to_money((row.prior or 0) + (row.opening_adjustment or 0))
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
