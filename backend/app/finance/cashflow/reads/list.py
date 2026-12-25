"""资金流水明细列表。"""
from __future__ import annotations
from datetime import date
from typing import Any
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from ..rows import flow_row
from ._shared import _apply_cashflow_filters

def list_cashflows(
    session: Session,
    *,
    pool_id: int | None = None,
    order_id: int | None = None,
    direction: str | None = None,
    balance_flows: bool = False,
    exclude_transfers: bool = False,
    occurred_from: date | None = None,
    occurred_to: date | None = None,
    ledger_type: str | None = None,
    accounting_attribute: str | None = None,
    category: str | None = None,
    created_by: str | None = None,
    keyword: str | None = None,
    sort_desc: bool = True,
    limit: int = 100,
    offset: int = 0,
    user: CurrentUser | None = None,
) -> tuple[list[dict[str, Any]], int]:
    """统一查询资金明细，直接返回订单号，避免前端按日期和金额猜来源。

    返回 (本页明细, 命中总数)；总数用于前端判断是否还有更多数据。
    关键字搜索覆盖流水号 / 类别 / 摘要 / 订单号，与本函数同一份条件（含合计）一致。
    """
    if pool_id is not None and user is not None and not user.can_see_pool(pool_id):
        return [], 0
    stmt = _apply_cashflow_filters(
        select(Cashflow, Order.order_no).outerjoin(Order, Order.id == Cashflow.order_id),
        session=session,
        pool_id=pool_id,
        order_id=order_id,
        direction=direction,
        balance_flows=balance_flows,
        exclude_transfers=exclude_transfers,
        occurred_from=occurred_from,
        occurred_to=occurred_to,
        ledger_type=ledger_type,
        accounting_attribute=accounting_attribute,
        category=category,
        created_by=created_by,
        keyword=keyword,
        user=user,
    )

    total = session.scalar(stmt.with_only_columns(func.count(Cashflow.id), maintain_column_froms=True)) or 0
    if offset >= total:
        return [], total
    ordering = (Cashflow.occurred_on.desc(), Cashflow.id.desc()) if sort_desc else (Cashflow.occurred_on, Cashflow.id)
    page = stmt.order_by(*ordering).limit(limit).offset(offset)
    if offset:
        # 只对主键分页。需要订单归属或订单号筛选时保留内层联接，否则 PG 可裁掉它。
        keys = page.with_only_columns(Cashflow.id, maintain_column_froms=True).subquery()
        page = (
            select(Cashflow, Order.order_no)
            .join(keys, keys.c.id == Cashflow.id)
            .outerjoin(Order, Order.id == Cashflow.order_id)
            .order_by(*ordering)
        )
    rows = [flow_row(flow, order_no) for flow, order_no in session.execute(page)]
    return rows, total
