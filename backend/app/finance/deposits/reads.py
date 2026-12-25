"""押金查询：列表与在押合计。"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import PERM_DEPOSIT_READ, PERM_DEPOSIT_READ_STUDIO, CurrentUser
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.overview.balances import deposit_amounts_query, deposit_totals_query
from app.shared.scope import visible_pool_ids


def _visible_ledgers(user: CurrentUser) -> tuple[str, ...]:
    return tuple(ledger for ledger, permission in (
        ("BUSINESS", PERM_DEPOSIT_READ), ("STUDIO", PERM_DEPOSIT_READ_STUDIO),
    ) if user.has(permission))


def list_deposits(
    session: Session,
    *,
    pool_id: int | None = None,
    user: CurrentUser | None = None,
    limit: int,
    offset: int = 0,
) -> tuple[list[Deposit], int]:
    visible = visible_pool_ids(user, pool_id=pool_id)
    if visible == []:
        return [], 0
    stmt = select(Deposit)
    if user is not None:
        stmt = stmt.where(Deposit.ledger_type.in_(_visible_ledgers(user)))
    if visible is not None:
        stmt = stmt.where(Deposit.pool_id.in_(visible))
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    items = list(session.scalars(stmt.order_by(Deposit.id).limit(limit).offset(offset)).all())
    return items, total


def outstanding_deposits(session: Session, *, pool_id, user: CurrentUser, limit: int, offset: int, by_amount: bool, due=None, by_due=False):
    visible = visible_pool_ids(user, pool_id=pool_id)
    balances = deposit_amounts_query(visible, ledger_types=_visible_ledgers(user)).subquery()
    matched = select(Deposit, balances.c.held).join(balances, balances.c.id == Deposit.id).where(balances.c.held > 0)
    today = date.today()
    expected = Deposit.expected_release_on
    conditions = {
        "overdue": expected < today,
        "today": expected == today,
        "week": expected.between(today + timedelta(days=1), today + timedelta(days=7)),
        "missing": expected.is_(None),
    }
    if due:
        matched = matched.where(conditions[due])
    scope = matched.subquery()
    total, amount = session.execute(select(func.count(), func.coalesce(func.sum(scope.c.held), 0)).select_from(scope)).one()
    ordering = (balances.c.held.desc(), Deposit.paid_on, Deposit.id) if by_amount else (Deposit.paid_on, Deposit.id)
    if by_due:
        ordering = (expected.asc().nulls_last(), Deposit.paid_on, Deposit.id)
    rows = session.execute(matched.order_by(*ordering).limit(limit).offset(offset)).all()
    return [row.Deposit for row in rows], total, {row.Deposit.id: row.held for row in rows}, to_money(amount)


def deposit_held_total(
    session: Session,
    pool_id: int | None = None,
    *,
    user: CurrentUser | None = None,
) -> Decimal:
    """按资金账户的当日在押口径，汇总当前用户可见的押金。"""
    visible = visible_pool_ids(user, pool_id=pool_id)
    if visible == []:
        return Decimal("0.00")
    totals = deposit_totals_query(visible, ledger_types=_visible_ledgers(user) if user is not None else None).subquery()
    return to_money(session.scalar(select(func.sum(totals.c.held))) or 0)


def deposit_summary(session: Session, *, pool_id: int | None, user: CurrentUser) -> dict[str, Decimal]:
    """与资金总览共用截止今日的押金口径，按权限汇总，不受列表分页影响。"""
    keys = ("held", "paid", "returned", "lost")
    visible = visible_pool_ids(user, pool_id=pool_id)
    if visible == []:
        return dict.fromkeys(keys, Decimal("0.00"))
    totals = deposit_totals_query(visible, breakdown=True, ledger_types=_visible_ledgers(user)).subquery()
    row = session.execute(select(*(func.sum(totals.c[key]).label(key) for key in keys))).mappings().one()
    return {key: to_money(row[key] or 0) for key in keys}
