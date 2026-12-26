"""在途成本的账户范围、非押金收支和入库日期汇总。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import PERM_FINANCE_READ, CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.shared.orders.amount_scope import complete_amount_scope
from app.shared.orders.order_amounts import non_deposit_cashflow_filter
from app.shared.scope import visible_pool_ids

from .stock_scope import in_stock_order_ids_query


def cost_pool_ids(user: CurrentUser | None):
    return [] if user and not user.is_admin and not user.has(PERM_FINANCE_READ) else visible_pool_ids(user)


def _transit_cost_query(pool_ids):
    """在库订单全部日期的有效支出减收入。押金独立统计，交付、退回、取消和损失均不进入在途成本。"""
    signed_amount = case((Cashflow.direction == "OUT", Cashflow.amount), else_=-Cashflow.amount)
    query = select(func.coalesce(func.sum(signed_amount), 0).label("cost")).where(
        Cashflow.order_id.is_not(None),
        Cashflow.deleted_at.is_(None),
        non_deposit_cashflow_filter(),
    )
    return query.where(Cashflow.pool_id.in_(pool_ids)) if pool_ids is not None else query


def in_transit_cost_query(order_ids, *, pool_ids=None):
    return _transit_cost_query(pool_ids).where(Cashflow.order_id.in_(order_ids))


def in_transit_cost_by_order_query(*, pool_ids=None):
    """供在途明细和每日经营按各自的可见订单范围取数。"""
    return _transit_cost_query(pool_ids).add_columns(Cashflow.order_id).group_by(Cashflow.order_id)


def report_stock_order_ids(session, *, date_from, date_to, user):
    ids = in_stock_order_ids_query(session, date_from=date_from, date_to=date_to, user=user)
    return ids.where(complete_amount_scope(user)) if user is not None else ids


def in_transit_cost_by_entry_date(
    session: Session,
    *,
    date_from: date | None = None,
    date_to: date | None = None,
    user: CurrentUser | None = None,
) -> Decimal:
    """按入库日期汇总仍在库账号成本，不加载库存明细。"""
    order_ids = report_stock_order_ids(session, date_from=date_from, date_to=date_to, user=user)
    return to_money(session.scalar(in_transit_cost_query(order_ids, pool_ids=cost_pool_ids(user))) or 0)
