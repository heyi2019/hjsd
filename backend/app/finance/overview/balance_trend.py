"""系统业务期间内的可见账户日末余额。"""
from datetime import date, timedelta

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from app.core.money import ZERO, to_money
from app.core.security import CurrentUser
from app.domain.enums import Direction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.account_daily import AccountDailyPart
from .balances import account_totals_query
from .calibrations import covered_by_count, latest_calibration_query
from app.shared.business_period import business_period
from app.finance.overview.daily_rollup import daily_settings
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.scope import visible_pool_ids


def _daily_changes(pool_ids, start: date, cutoff: date):
    """两侧先按可见账户过滤，保留只有流水或只有实盘的日期。"""
    flows = select(
        Cashflow.pool_id, Cashflow.occurred_on, Cashflow.id, Cashflow.source_type, Cashflow.entry_source,
        case((Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=-Cashflow.amount).label("net"),
    ).where(
        Cashflow.pool_id.in_(pool_ids), Cashflow.occurred_on.between(start, cutoff),
        Cashflow.deleted_at.is_(None), business_cashflow_filter(),
    ).subquery()
    counts = latest_calibration_query(pool_ids, cutoff, daily_since=start).subquery()
    flow, count = flows.c, counts.c
    day = func.coalesce(flow.occurred_on, count.reconciled_on)
    pool = func.coalesce(flow.pool_id, count.pool_id)
    covered = covered_by_count(count.reconciled_on, count.calibration_flow_ids, flow=flow)
    return select(
        day.label("day"), pool.label("pool_id"), count.statement_balance,
        func.coalesce(func.sum(flow.net), 0).label("net"),
        func.coalesce(func.sum(flow.net).filter(covered), 0).label("covered"),
    ).select_from(flows.join(counts, and_(
        flow.pool_id == count.pool_id, flow.occurred_on == count.reconciled_on,
    ), full=True)).group_by(day, pool, count.statement_balance)


def _rolled_changes(pool_ids, start, cutoff):
    part = AccountDailyPart
    net = case((part.direction == Direction.IN.value, part.amount), else_=-part.amount)
    flows = select(part.pool_id, part.day, func.sum(net).label("net")).where(
        part.pool_id.in_(pool_ids), part.day.between(start, cutoff),
    ).group_by(part.pool_id, part.day).having(func.sum(part.entries) > 0).subquery()
    counts = latest_calibration_query(pool_ids, cutoff, daily_since=start).subquery()
    flow, count = flows.c, counts.c
    ids = count.calibration_flow_ids
    signed = case((Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=-Cashflow.amount)
    partial = select(func.sum(signed)).where(
        Cashflow.pool_id == count.pool_id, Cashflow.occurred_on == count.reconciled_on,
        Cashflow.deleted_at.is_(None), business_cashflow_filter(), covered_by_count(count.reconciled_on, ids),
    ).correlate(counts).scalar_subquery()
    return select(
        func.coalesce(flow.day, count.reconciled_on).label("day"),
        func.coalesce(flow.pool_id, count.pool_id).label("pool_id"), count.statement_balance,
        func.coalesce(flow.net, 0).label("net"),
        func.coalesce(case((ids.is_not(None), partial), else_=flow.net), 0).label("covered"),
    ).select_from(flows.join(counts, and_(
        flow.pool_id == count.pool_id, flow.day == count.reconciled_on,
    ), full=True))


def balance_trend(session: Session, *, user: CurrentUser) -> dict:
    cutoff = date.today()
    first_day, use_daily = daily_settings(session)
    start, _ = business_period(cutoff, first_day)
    visible = visible_pool_ids(user)
    opening = [] if visible == [] else session.execute(
        account_totals_query(visible, as_of=start - timedelta(days=1), trend_opening=True, use_daily=use_daily)
    ).all()
    running = {row.pool_id: row.income - row.expense for row in opening}
    adjustments = {row.pool_id: row.adjustment for row in opening}
    pools = sorted(running)
    changes = {}
    if pools:
        statement = _rolled_changes if use_daily else _daily_changes
        changes = {(row.day, row.pool_id): row for row in session.execute(statement(pools, start, cutoff))}

    days = []
    for offset in range((cutoff - start).days + 1):
        day = start + timedelta(days=offset)
        accounts = []
        for pool in pools:
            change = changes.get((day, pool))
            calibrated = change is not None and change.statement_balance is not None
            if calibrated:
                # 实盘覆盖此前全部净流水和当天已纳入的部分，替换旧校准额，保留实盘后收支。
                adjustments[pool] = change.statement_balance - running[pool] - change.covered
            if change is not None:
                running[pool] += change.net
            accounts.append({
                "pool_id": pool, "balance": to_money(running[pool] + adjustments[pool]),
                "adjustment": to_money(adjustments[pool]), "calibrated": calibrated,
            })
        days.append({"day": day, "accounts": accounts,
                     "balance": to_money(sum((row["balance"] for row in accounts), ZERO))})
    return {"days": days}
