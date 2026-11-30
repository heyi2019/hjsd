"""对账记录和余额快照的可见范围查询。"""
from __future__ import annotations

from collections.abc import Iterable

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import BalanceSnapshot, Reconciliation
from app.finance.pool_scope import visible_pool_ids


def list_reconciliations(
    session: Session,
    *,
    pool_id: int | None = None,
    pool_ids: Iterable[int] | None = None,
    user: CurrentUser | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[Reconciliation] | tuple[list[Reconciliation], int]:
    visible = visible_pool_ids(user, pool_id=pool_id, pool_ids=pool_ids)
    if visible == []:
        return ([], 0) if limit is not None else []
    stmt = select(Reconciliation)
    if visible is not None:
        stmt = stmt.where(Reconciliation.pool_id.in_(visible))
    total = (session.scalar(select(func.count()).select_from(stmt.subquery())) or 0) if limit is not None else None
    items = list(session.scalars(
        stmt.order_by(Reconciliation.reconciled_on.desc(), Reconciliation.id.desc()).limit(limit).offset(offset)
    ).all())
    return (items, total) if limit is not None else items


def list_balance_snapshots(
    session: Session,
    *,
    pool_id: int | None = None,
    user: CurrentUser | None = None,
) -> list[BalanceSnapshot]:
    """查询随对账即时固化的余额快照（FIN-01-05），按日期倒序。"""
    stmt = select(BalanceSnapshot)
    if pool_id is not None:
        if user is not None and not user.can_see_pool(pool_id):
            return []
        stmt = stmt.where(BalanceSnapshot.pool_id == pool_id)
    elif user is not None and not (user.is_admin or user.owner_scope == "ALL"):
        stmt = stmt.where(BalanceSnapshot.pool_id.in_(sorted(user.pool_ids)))
    return list(
        session.scalars(
            stmt.order_by(BalanceSnapshot.snapshot_on.desc(), BalanceSnapshot.id.desc())
        ).all()
    )


