"""对账记录和余额快照的可见范围查询。"""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import Date, and_, case, cast, func, select, true
from sqlalchemy.orm import Session, defer

from app.domain.enums import ReconciliationStatus
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import BalanceSnapshot, Reconciliation
from app.shared.scope import visible_pool_ids


def list_reconciliations(
    session: Session,
    *,
    pool_id: int | None = None,
    user: CurrentUser | None = None,
    pending_as_of: date | None = None,
    limit: int,
    offset: int = 0,
) -> tuple[list[Reconciliation], int]:
    items, total, _, _, _ = reconciliation_page(session, pool_id=pool_id, user=user, pending_as_of=pending_as_of,
                                           limit=limit, offset=offset)
    return items, total


def reconciliation_page(session: Session, *, pool_id, user, pending_as_of, limit: int, offset: int, state=None, start=None, end=None, age=None, record_id: int | None = None):
    visible = visible_pool_ids(user, pool_id=pool_id)
    kind = case(
        (Reconciliation.adjust_balance, "calibrated"),
        (and_(Reconciliation.status == ReconciliationStatus.RESOLVED.value, Reconciliation.difference == 0,
              Reconciliation.resolved_at.is_(None)), "matched"),
        (Reconciliation.status == ReconciliationStatus.OPEN.value, "open"),
        else_="resolved",
    )
    today = date.today()
    registered_on = cast(Reconciliation.created_at, Date)
    age_band = case(
        (registered_on >= today - timedelta(days=7), 0),
        (registered_on >= today - timedelta(days=30), 1),
        (registered_on >= today - timedelta(days=60), 2),
        else_=3,
    )
    scope = select(Reconciliation.id, Reconciliation.reconciled_on, Reconciliation.difference,
                   kind.label("kind"), age_band.label("age"))

    if record_id is not None:
        scope = scope.where(Reconciliation.id == record_id)
    if visible is not None:
        scope = scope.where(Reconciliation.pool_id.in_(visible))
    if pending_as_of is not None:
        scope = scope.where(Reconciliation.status == ReconciliationStatus.OPEN.value, Reconciliation.reconciled_on <= pending_as_of)
    if start is not None:
        scope = scope.where(Reconciliation.reconciled_on >= start)
    if end is not None:
        scope = scope.where(Reconciliation.reconciled_on <= end)
    scope = scope.cte("visible_checks")
    keys = ("matched", "open", "resolved", "calibrated")
    open_check = scope.c.kind == "open"
    bands = [and_(open_check, scope.c.age == index) for index in range(4)]
    # 先按状态和未处理账龄汇总，重复筛选只落在最多七个小计上。
    band = case((open_check, scope.c.age))
    subtotals = (
        select(scope.c.kind, band.label("age"), func.count().label("quantity"),
               func.sum(func.abs(scope.c.difference)).filter(open_check).label("amount"))
        .group_by(scope.c.kind, band).subquery()
    )

    def subtotal(column, condition):
        return func.coalesce(func.sum(column).filter(condition), 0)

    counts = select(
        *(subtotal(subtotals.c.quantity, subtotals.c.age == index).label(f"age_count_{index}") for index in range(4)),
        *(subtotal(subtotals.c.amount, subtotals.c.age == index).label(f"age_amount_{index}") for index in range(4)),
        *(subtotal(subtotals.c.quantity, subtotals.c.kind == key).label(key) for key in keys),
        func.coalesce(func.sum(subtotals.c.amount), 0).label("open_difference"),
    ).subquery()
    page = select(scope.c.id)
    if age is not None:
        page = page.where(bands[age])
    elif state:
        page = page.where(scope.c.kind == state)
    page = page.order_by(scope.c.reconciled_on.desc(), scope.c.id.desc()).limit(limit).offset(offset).subquery()
    # 列表与汇总无需加载每次实盘的流水编号快照。
    rows = session.execute(select(Reconciliation, counts).options(defer(Reconciliation.calibration_flow_ids))
                           .select_from(counts.outerjoin(page, true()))
                           .outerjoin(Reconciliation, Reconciliation.id == page.c.id)
                           .order_by(Reconciliation.reconciled_on.desc(), Reconciliation.id.desc())).all()
    totals = {key: int(rows[0]._mapping[key]) for key in keys}
    summary = rows[0]._mapping
    aging = [{"age": index, "count": int(summary[f"age_count_{index}"]), "amount": summary[f"age_amount_{index}"]}
             for index in range(4)]
    total = aging[age]["count"] if age is not None else totals[state] if state else sum(totals.values())
    return [row[0] for row in rows if row[0] is not None], total, totals, summary["open_difference"], aging


def list_balance_snapshots(
    session: Session,
    *,
    pool_id: int | None = None,
    user: CurrentUser | None = None,
) -> list[BalanceSnapshot]:
    """查询随对账即时固化的余额快照（FIN-01-05），按日期倒序。"""
    visible = visible_pool_ids(user, pool_id=pool_id)
    if visible == []:
        return []
    stmt = select(BalanceSnapshot)
    if visible is not None:
        stmt = stmt.where(BalanceSnapshot.pool_id.in_(visible))
    return list(
        session.scalars(
            stmt.order_by(BalanceSnapshot.snapshot_on.desc(), BalanceSnapshot.id.desc())
        ).all()
    )
