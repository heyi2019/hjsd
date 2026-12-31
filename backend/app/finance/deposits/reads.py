"""押金查询：列表与在押合计。"""
from __future__ import annotations

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import case, func, literal, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import PERM_DEPOSIT_READ, PERM_DEPOSIT_READ_STUDIO, CurrentUser
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.overview.deposit_amounts import deposit_amounts_query
from app.shared.scope import visible_pool_ids


def _visible_ledgers(user: CurrentUser) -> tuple[str, ...]:
    return tuple(ledger for ledger, permission in (
        ("BUSINESS", PERM_DEPOSIT_READ), ("STUDIO", PERM_DEPOSIT_READ_STUDIO),
    ) if user.has(permission))


def list_deposits(
    session: Session,
    *,
    pool_id: int | None = None,
    record_id: int | None = None,
    user: CurrentUser | None = None,
    limit: int,
    offset: int = 0,
) -> tuple[list[Deposit], int]:
    visible = visible_pool_ids(user, pool_id=pool_id)
    if visible == []:
        return [], 0
    stmt = select(Deposit)
    if record_id is not None:
        stmt = stmt.where(Deposit.id == record_id)
    if user is not None:
        stmt = stmt.where(Deposit.ledger_type.in_(_visible_ledgers(user)))
    if visible is not None:
        stmt = stmt.where(Deposit.pool_id.in_(visible))
    total = session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    items = list(session.scalars(stmt.order_by(Deposit.id).limit(limit).offset(offset)).all())
    return items, total


def deposit_age(today: date):
    return case(
        (Deposit.paid_on >= today - timedelta(days=7), 0),
        (Deposit.paid_on >= today - timedelta(days=30), 1),
        (Deposit.paid_on >= today - timedelta(days=60), 2),
        else_=3,
    )


def outstanding_deposits(session: Session, *, pool_id, user: CurrentUser, limit: int, offset: int, by_amount: bool, due=None, by_due=False, age: int | None = None):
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
    if age is not None:
        matched = matched.where(deposit_age(today) == age)
    scope = matched.subquery()
    total, amount = session.execute(select(func.count(), func.coalesce(func.sum(scope.c.held), 0)).select_from(scope)).one()
    ordering = (balances.c.held.desc(), Deposit.paid_on, Deposit.id) if by_amount else (Deposit.paid_on, Deposit.id)
    if by_due:
        ordering = (expected.asc().nulls_last(), Deposit.paid_on, Deposit.id)
    rows = session.execute(matched.order_by(*ordering).limit(limit).offset(offset)).all()
    return [row.Deposit for row in rows], total, {row.Deposit.id: row.held for row in rows}, to_money(amount)


def deposit_held_query(pool_id: int | None = None, *, user: CurrentUser | None = None):
    """直接汇总可见押金的当日占用，避免先按账户分组再求和。"""
    visible = visible_pool_ids(user, pool_id=pool_id)
    if visible == []:
        return select(literal(0))
    deposits = deposit_amounts_query(visible, ledger_types=_visible_ledgers(user) if user is not None else None).subquery()
    return select(func.coalesce(func.sum(deposits.c.held), 0))


def deposit_held_total(
    session: Session,
    pool_id: int | None = None,
    *,
    user: CurrentUser | None = None,
) -> Decimal:
    """按资金账户的当日在押口径，汇总当前用户可见的押金。"""
    return to_money(session.scalar(deposit_held_query(pool_id, user=user)))


def deposit_summary(session: Session, *, pool_id: int | None, user: CurrentUser) -> dict:
    """按同一快照汇总在押余额和各账龄分档。"""
    keys = ("held", "paid", "returned", "lost")
    today = date.today()
    visible = visible_pool_ids(user, pool_id=pool_id)
    deposits = deposit_amounts_query(visible, as_of=today, breakdown=True, ledger_types=_visible_ledgers(user)).subquery()
    age = deposit_age(today)
    stmt = select(
        age.label("age"), func.count().filter(deposits.c.held > 0).label("count"),
        *(func.sum(deposits.c[key]).label(key) for key in keys),
    ).join_from(deposits, Deposit, Deposit.id == deposits.c.id).group_by(age)
    rows = {row.age: row for row in session.execute(stmt).mappings()}
    return {
        **{key: to_money(sum(row[key] for row in rows.values())) for key in keys},
        "aging": [
            {"age": index, "count": rows[index]["count"], "held": to_money(rows[index].held)}
            if index in rows else {"age": index, "count": 0, "held": to_money(0)}
            for index in range(4)
        ],
    }
