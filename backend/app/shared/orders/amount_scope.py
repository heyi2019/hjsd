"""整单收支及利润只有在全部有效流水可见时才能对外展示。"""
from collections.abc import Sequence

from sqlalchemy import false, or_, select, true
from sqlalchemy.orm import Session

from app.core.security import PERM_FINANCE_READ, CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order


def complete_amount_scope(user: CurrentUser):
    if user.is_admin:
        return true()
    if not user.has(PERM_FINANCE_READ) or not user.pool_ids:
        return false()
    blocked = select(Cashflow.order_id).where(
        Cashflow.order_id.is_not(None), Cashflow.deleted_at.is_(None),
        or_(Cashflow.pool_id.is_(None), Cashflow.pool_id.not_in(user.pool_ids)),
    )
    return Order.id.not_in(blocked)


def restricted_order_ids(db: Session, orders: Sequence[Order], user: CurrentUser | None) -> set[int]:
    if not orders or user is None or user.is_admin:
        return set()
    return restricted_amount_ids(db, {order.id for order in orders}, user)


def restricted_amount_ids(db: Session, ids: set[int], user: CurrentUser | None) -> set[int]:
    if not ids or user is None or user.is_admin:
        return set()
    if not user.has(PERM_FINANCE_READ) or not user.pool_ids:
        return ids
    return set(db.scalars(select(Order.id).where(Order.id.in_(ids), ~complete_amount_scope(user))))
