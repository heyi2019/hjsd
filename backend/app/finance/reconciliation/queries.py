"""对账记录和余额快照的可见范围查询。"""
from __future__ import annotations

from datetime import date

from sqlalchemy import and_, case, func, select, true
from sqlalchemy.orm import Session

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
    items, total, _, _ = reconciliation_page(session, pool_id=pool_id, user=user, pending_as_of=pending_as_of,
                                           limit=limit, offset=offset)
    return items, total


def reconciliation_page(session: Session, *, pool_id, user, pending_as_of, limit: int, offset: int, state=None, start=None, end=None):
    visible = visible_pool_ids(user, pool_id=pool_id)
    kind = case(
        (Reconciliation.adjust_balance, "calibrated"),
        (and_(Reconciliation.status == ReconciliationStatus.RESOLVED.value, Reconciliation.difference == 0,
              Reconciliation.resolved_at.is_(None)), "matched"),
        (Reconciliation.status == ReconciliationStatus.OPEN.value, "open"),
        else_="resolved",
    )
    scope = select(Reconciliation.id, Reconciliation.reconciled_on, Reconciliation.difference, kind.label("kind"))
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
    counts = select(
        *(func.count().filter(scope.c.kind == key).label(key) for key in keys),
        func.coalesce(func.sum(func.abs(scope.c.difference)).filter(scope.c.kind == "open"), 0).label("open_difference"),
    ).subquery()
    page = select(scope.c.id)
    if state:
        page = page.where(scope.c.kind == state)
    page = page.order_by(scope.c.reconciled_on.desc(), scope.c.id.desc()).limit(limit).offset(offset).subquery()
    rows = session.execute(select(Reconciliation, counts).select_from(counts.outerjoin(page, true()))
                           .outerjoin(Reconciliation, Reconciliation.id == page.c.id)
                           .order_by(Reconciliation.reconciled_on.desc(), Reconciliation.id.desc())).all()
    totals = {key: rows[0]._mapping[key] for key in keys}
    return [row[0] for row in rows if row[0] is not None], totals[state] if state else sum(totals.values()), totals, rows[0]._mapping["open_difference"]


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
