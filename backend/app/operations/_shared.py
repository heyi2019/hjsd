"""operations._shared：报表共用的期间校验、金额归集、坏账与范围过滤工具。

口径红线：账号买入及订单成本通过资金明细归集为成本，**不进运营费用**；返点是收入的其中项，不单列成独立收益、不摊给业务。
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from functools import cache
from typing import Any
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.shared.report_snapshot import has_report_snapshot
from app.shared.scope import order_scope_filter
from app.shared.orders.amount_scope import complete_amount_scope
from sqlalchemy import ColumnElement, Select, case, func, select
from sqlalchemy.orm import Session
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_amounts import cashflow_buckets_by_order, order_profit_flow_by_order, posted_cashflow_source
from app.shared.orders.order_noncash import noncash_candidate_ids
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.orders.order_sale import with_latest_posted_sale

ZERO = Decimal("0")
REPORT_NAMES = frozenset(
    {
        "monthly-pnl",
        "commission",
        "business-pnl",
        "order-profit",
        "daily-pnl",
    }
)

def analysis_group_value(field):
    snapshot = Order.account_snapshot[field].as_string()
    return func.coalesce(func.nullif(snapshot, ""), func.nullif(getattr(Account, field), ""), "未填写")


def _validate_date_range(
    from_date: date | None, to_date: date | None
) -> None:
    if from_date is not None and to_date is not None and from_date > to_date:
        raise Validation(
            "开始日期不能晚于结束日期",
            details={"from": from_date.isoformat(), "to": to_date.isoformat()},
        )


# ----------------------------------------------- 坏账 / 期间 / 范围过滤
def _sum_report_field(items: list[dict[str, Any]], field: str) -> Decimal:
    return sum((item[field] for item in items), ZERO)


def profit_report_filters(sale_date, from_date: date | None, to_date: date | None):
    """按调用方提供的核算日期筛选订单。"""
    filters = [sale_date.is_not(None)]
    if from_date is not None:
        filters.append(sale_date >= from_date)
    if to_date is not None:
        filters.append(sale_date <= to_date)
    return filters


def scoped_order_dates(session: Session, stmt: Select[Any], user: CurrentUser | None):
    """权限内的订单日期只求值一次，避免 PostgreSQL 内联后为每个日期条件重新查事件。"""
    return _apply_order_scope(stmt, user, session).cte("period_orders").prefix_with("MATERIALIZED")


@cache
def _profit_dates(include_unfinished_installments: bool):
    """仅复用无参数的核算日 SQL 表达式。权限、日期范围和查询结果仍按请求处理。"""
    return recognized_profit_date_expression(
        include_unfinished_installments=include_unfinished_installments, sale_date=OrderEvent.occurred_on,
    )


def period_order_query(
    session: Session, stmt: Select[Any], *, from_date: date | None, to_date: date | None,
    user: CurrentUser | None, sale_date: ColumnElement[date] | None = None,
    include_unfinished_installments: bool = False,
) -> Select[Any]:
    """默认按利润核算日筛选，分润和售出成本传入各自的日期口径。"""
    if sale_date is None:
        stmt = with_latest_posted_sale(stmt)
        sale_date = _profit_dates(include_unfinished_installments)
    orders = scoped_order_dates(session, stmt.add_columns(sale_date.label("sale_date")), user)
    return select(orders).where(*profit_report_filters(orders.c.sale_date, from_date, to_date))


def cashflow_totals_by_order(
    session: Session,
    *,
    order_ids: Iterable[int] | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    rebate_totals: dict[int, Decimal] | None = None,
) -> dict[int, tuple[Decimal, Decimal, Decimal]]:
    """按订单汇总资金明细 (所有收入, 所有支出, 其中账号成本)。

    2026-11-05 用户裁决：利润 = 单订单所有收入 − 所有支出，可正可负可 0；
    资金走向只有收入 / 支出两种，不以「是否生成 cashflow 行」为界。
    本函数是报表侧唯一取数口，与分润基数 `order_cashflow_profit` 同源：
    不看审核状态，收支性质由方向表达；冲销流水本身是反向流水自然计入；
    回收估值和非现金回收成本由 `order_profit_flow_by_order` 补齐。
    押金损失是「已占用押金转费用」的定性转换、非第二次现金流出，由
    `business_cashflow_filter` 排除，与订单利润明细 `order_cashflow_profit_by_order` 同源。
    调用方传入的 order_ids 必须已过权限范围。
    """
    # 聚合口径唯一原语在 shared/orders/order_amounts；报表与分润基数从同一 bucket 投影。
    return cashflow_buckets_by_order(
        session, order_ids=order_ids, from_date=from_date, to_date=to_date, rebate_totals=rebate_totals
    )


def period_profit_groups(session: Session, period, *, limit=None, offset=0, sort_desc=True, dated=False, rebate_totals=None):
    """普通订单直接分组。仅本页和需要核对非现金凭证的订单返回编号。"""
    orders = period.cte("recognized_orders")
    posted, order_column = posted_cashflow_source(session)
    cash = posted.where(order_column.in_(select(orders.c.id))).subquery()
    stmt = select().select_from(orders).outerjoin(cash, cash.c.order_id == orders.c.id)
    special = orders.c.id.in_(noncash_candidate_ids())
    needs_adjustment = special.label("needs_adjustment")
    keys = [orders.c.order_type, needs_adjustment]
    if dated:
        keys.append(orders.c.sale_date.label("recognized_on"))
    if limit is not None:
        ordering = (orders.c.sale_date, orders.c.id)
        if sort_desc:
            ordering = tuple(key.desc() for key in ordering)
        page = select(orders.c.id, orders.c.sale_date).order_by(*ordering).limit(limit).offset(offset).subquery()
        stmt = stmt.outerjoin(page, page.c.id == orders.c.id)
        special = special | page.c.id.is_not(None)
        keys.append(page.c.sale_date)
        stmt = stmt.order_by(*[
            key.desc().nullslast() if sort_desc else key.asc().nullslast() for key in (page.c.sale_date, page.c.id)
        ]).group_by(page.c.id)
    detail = case((special, orders.c.id)).label("detail_id")
    stmt = stmt.add_columns(
        *keys, detail, func.count().label("quantity"),
        func.coalesce(func.sum(cash.c.income), 0).label("income"),
        func.coalesce(func.sum(cash.c.expense), 0).label("expense"),
    ).group_by(*keys, detail)
    # 本地 5 千单执行计划中 LLVM 编译占了大半时间。仅对本次聚合跳过编译，
    # 不改变连接池默认值；查询异常时由事务回滚恢复。
    connection = session.connection()
    jit = "off" if has_report_snapshot(session) else connection.exec_driver_sql("SHOW jit").scalar_one()
    if jit == "on":
        connection.exec_driver_sql("SET LOCAL jit = off")
    rows = session.execute(stmt).all()
    if jit == "on":
        connection.exec_driver_sql("SET LOCAL jit = on")
    ids = [row.detail_id for row in rows if row.needs_adjustment]
    adjustments = order_profit_flow_by_order(session, order_ids=ids, rebate_totals=rebate_totals) if ids else {}
    for row in rows:
        extra, recovery = adjustments.get(row.detail_id, (ZERO, ZERO))
        yield row, row.income + extra, row.expense + recovery


def _month_key(value: date) -> str:
    return f"{value.year:04d}-{value.month:02d}"


def _apply_order_scope(stmt: Select[Any], user: CurrentUser | None, session: Session) -> Select[Any]:
    if user is None:
        return stmt
    stmt = stmt.where(complete_amount_scope(user))
    scope = order_scope_filter(user, session)
    return stmt.where(scope) if scope is not None else stmt
