"""工作台库存提醒、库龄与成本预警。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import case, func, literal, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order

from ._common import AGE_WARNING_MAX_DAYS
from .stock_scope import in_stock_orders, open_inventory_order
from .transit_cost import cost_pool_ids, in_transit_cost_query


def inventory_aging_filter(reference: date, default_days: int | None, days_by_type: dict[str, int] | None):
    """台账库存按订单业务类型匹配提醒天数，超过指定自然日才触发。"""
    def expired(days: int):
        return Account.inventory_entry_at < datetime.combine(reference - timedelta(days=days), time.min)

    fallback = expired(default_days) if default_days is not None else literal(False)
    if not days_by_type:
        return fallback
    return case({code: expired(days) for code, days in days_by_type.items()},
                value=Order.order_type, else_=fallback)


def dashboard_inventory_query(
    session: Session,
    *,
    reminder_days: int | None,
    days_by_type: dict[str, int] | None = None,
    today: date | None = None,
    user: CurrentUser | None = None,
    cost_limit: Decimal | None = None,
):
    """工作台库存卡片和提醒与库存台账使用同一账号及订单范围。"""
    reference = today or date.today()
    aging = inventory_aging_filter(reference, reminder_days, days_by_type)
    overdue_cutoff = datetime.combine(
        reference - timedelta(days=AGE_WARNING_MAX_DAYS), time.min
    )
    # 成本涵盖全部在库记录，提醒仅统计仍在台账的订单。
    stocks = in_stock_orders(session, user).with_only_columns(
        Order.id, open_inventory_order().label("on_ledger"), aging.label("aging"),
        Account.inventory_entry_at, maintain_column_froms=True,
    ).cte("dashboard_stocks")
    stmt = select(
        func.count(), func.count().filter(stocks.c.aging),
        func.count().filter(stocks.c.inventory_entry_at < overdue_cutoff),
    ).select_from(stocks).where(stocks.c.on_ledger)
    if cost_limit is not None:
        stmt = stmt.add_columns(in_transit_cost_query(select(stocks.c.id), pool_ids=cost_pool_ids(user)).scalar_subquery())
    return stmt


def inventory_summary_values(row, cost_limit: Decimal | None) -> dict[str, Any]:
    summary = {"account_count": row[0], "aging_count": row[1], "overdue_count": row[2]}
    if cost_limit is not None and row[3] > cost_limit:
        summary["cost_alert"] = {"cost": to_money(row[3]), "limit": cost_limit}
    return summary


def dashboard_inventory_summary(session: Session, *, cost_limit: Decimal | None = None, **options) -> dict[str, Any]:
    stmt = dashboard_inventory_query(session, cost_limit=cost_limit, **options)
    return inventory_summary_values(session.execute(stmt).one(), cost_limit)
