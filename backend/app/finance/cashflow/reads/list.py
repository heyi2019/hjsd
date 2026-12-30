"""资金流水明细列表。"""
from __future__ import annotations
from typing import Any, Unpack
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from ..rows import flow_row
from app.finance.shared.cashflow_filters import CashflowFilters, _apply_cashflow_filters, reversal_exists


def list_cashflows(
    session: Session,
    *,
    sort_desc: bool = True,
    limit: int = 100,
    offset: int = 0,
    snapshot_total: int | None = None,
    **filters: Unpack[CashflowFilters],
) -> tuple[list[dict[str, Any]], int]:
    """统一查询资金明细，直接返回订单号，避免前端按日期和金额猜来源。

    返回 (本页明细, 命中总数)；总数用于前端判断是否还有更多数据。
    关键字搜索覆盖流水号 / 类别 / 摘要 / 订单号，与本函数同一份条件（含合计）一致。
    """
    keys = _apply_cashflow_filters(
        select(Cashflow.id).outerjoin(Order, Order.id == Cashflow.order_id),
        session=session, **filters,
    )

    # 首批只在主键上统计总数。后续批次仅在同一只读快照中复用该总数。
    ordering = (Cashflow.occurred_on.desc(), Cashflow.id.desc()) if sort_desc else (Cashflow.occurred_on, Cashflow.id)
    page = keys.order_by(*ordering).limit(limit).offset(offset)
    if snapshot_total is None:
        page = page.add_columns(func.count().over().label("matched_count"))
    page = page.subquery()
    query = (
        select(Cashflow, Order.order_no, Pool.name.label("pool_name"), reversal_exists().label("is_reversed"))
        .join(page, page.c.id == Cashflow.id)
        .outerjoin(Order, Order.id == Cashflow.order_id)
        .outerjoin(Pool, Pool.id == Cashflow.pool_id)
        .order_by(*ordering)
    )
    if snapshot_total is None:
        query = query.add_columns(page.c.matched_count)
    records = session.execute(query).all()
    if snapshot_total is None:
        if records:
            snapshot_total = records[0].matched_count
        elif offset or limit == 0:
            snapshot_total = session.scalar(keys.with_only_columns(func.count(), maintain_column_froms=True)) or 0
        else:
            snapshot_total = 0
    return [
        {**flow_row(row.Cashflow, row.order_no), "is_reversed": row.is_reversed, "pool_name": row.pool_name}
        for row in records
    ], snapshot_total
