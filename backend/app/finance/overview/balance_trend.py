"""系统业务期间内的可见账户日末余额。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import Direction, ReconciliationStatus
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.finance.overview.balances import account_totals_query
from app.shared.business_period import business_period, period_start_day
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.scope import visible_pool_ids


def balance_trend(session: Session, *, user: CurrentUser) -> dict:
    cutoff = date.today()
    start, _ = business_period(cutoff, period_start_day(session))
    visible = visible_pool_ids(user)
    opening = session.execute(account_totals_query(visible, as_of=start - timedelta(days=1))).all()
    running = {row.pool_id: row.income - row.expense for row in opening}
    adjustments = {row.pool_id: row.adjustment for row in opening}
    signed = case((Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=-Cashflow.amount)
    movements = defaultdict(list)
    for day, pool, amount in session.execute(
        select(Cashflow.occurred_on, Cashflow.pool_id, func.sum(signed))
        .where(Cashflow.pool_id.in_(running), Cashflow.occurred_on.between(start, cutoff),
               Cashflow.deleted_at.is_(None), business_cashflow_filter())
        .group_by(Cashflow.occurred_on, Cashflow.pool_id)
    ):
        movements[day].append((pool, amount))
    calibrations = defaultdict(set)
    for day, pool in session.execute(
        select(Reconciliation.reconciled_on, Reconciliation.pool_id).distinct()
        .where(Reconciliation.pool_id.in_(running), Reconciliation.reconciled_on.between(start, cutoff),
               Reconciliation.adjust_balance.is_(True), Reconciliation.status == ReconciliationStatus.RESOLVED.value)
    ):
        calibrations[day].add(pool)

    days = []
    for offset in range((cutoff - start).days + 1):
        day = start + timedelta(days=offset)
        for pool, amount in movements.get(day, ()):
            running[pool] += amount
        calibrated = calibrations.get(day, set())
        # 仅在有实盘的日期重算校准，沿用同日流水覆盖及历史更正口径。
        if calibrated:
            for row in session.execute(account_totals_query(sorted(calibrated), as_of=day)):
                adjustments[row.pool_id] = row.adjustment
        accounts = [
            {"pool_id": pool, "balance": to_money(net + adjustments[pool]),
             "adjustment": to_money(adjustments[pool]), "calibrated": pool in calibrated}
            for pool, net in sorted(running.items())
        ]
        days.append({"day": day, "accounts": accounts,
                     "balance": to_money(sum((row["balance"] for row in accounts), Decimal("0")))})
    return {"days": days}
