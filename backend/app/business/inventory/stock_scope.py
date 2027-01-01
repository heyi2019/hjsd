"""库存台账、报表与提醒的在库范围和可见性条件。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from functools import cache

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order

from app.domain.enums import AccountStatus
from .visibility import account_visibility_filter


@cache
def all_in_stock_orders():
    """无负责人过滤的基础语句。添加可见范围时 SQLAlchemy 返回新语句。"""
    return select(Account, Order).join(Order, Order.account_id == Account.id).where(
        Account.status == AccountStatus.WAITING.value,
    )


def in_stock_orders(session: Session, user: CurrentUser | None):
    stmt = all_in_stock_orders()
    scope = account_visibility_filter(session, user)
    return stmt.where(scope) if scope is not None else stmt


def open_inventory_order():
    return (Account.status == "WAITING") & Order.status.in_(("ACTIVE", "INSTALLMENT"))


def inventory_ledger_query(session: Session, user: CurrentUser | None):
    """可见在库账号及其进行中订单，供台账与库存提醒共用。"""
    return in_stock_orders(session, user).where(open_inventory_order())


def all_in_stock_order_ids_query():
    """供已确认拥有全量库存权限的查询使用。"""
    return all_in_stock_orders().with_only_columns(Order.id, maintain_column_froms=True)


def in_stock_order_ids_query(
    session: Session,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    user: CurrentUser | None = None,
):
    """按库存可见范围和入库日期选出当前在库订单。"""
    stmt = in_stock_orders(session, user).with_only_columns(Order.id, maintain_column_froms=True)
    if date_from is not None:
        stmt = stmt.where(
            Account.inventory_entry_at >= datetime.combine(date_from, time.min)
        )
    if date_to is not None and date_to < date.max:
        stmt = stmt.where(
            Account.inventory_entry_at < datetime.combine(date_to + timedelta(days=1), time.min)
        )
    return stmt
