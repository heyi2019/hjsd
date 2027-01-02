"""business.orders.queries：订单列表与计数查询（ORD-01）。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from functools import cache

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from app.business.profit_allocation.ledger_status import AllocationStatus, LedgerAllocations, matching_allocation_orders
from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.domain.trade_models.account import Account
from app.shared.orders.order_filters import order_id_in
from .filters import order_list_statement, order_status_values, restrict_ledger_rows
from .outbound_time import ledger_sale, outbound_time_expression, report_sales, sold_outbound_time
from .query_summaries import summarize_ledger


@dataclass(frozen=True)
class OrderPage:
    orders: list[Order]
    total: int
    allocations: LedgerAllocations | None
    summary: dict[str, object] | None


@cache
def _outbound_key():
    # 表达式不含请求参数，筛选和权限仍由本次查询提供。
    return outbound_time_expression().label("ledger_outbound")


@cache
def _bulk_outbound_key():
    # 仅复用无请求参数的排序表达式，工作室和可见范围仍在执行时应用。
    sales = report_sales()
    return sales, outbound_time_expression(sale_time=sales.c.sold_at).label("ledger_outbound")


def _outbound_ordering(desc, outbound, entry, order_id):
    return (
        (outbound.desc() if desc else outbound.asc()).nullslast(),
        entry.desc().nullslast(), order_id.desc(),
    )


def _ledger_ordering(sort_desc: bool | None, sale_time=None):
    if sort_desc is None:
        return Order.trade_date.desc(), Order.id.desc()
    # 代挂系统下架不参与分润，取消分润归期不改写台账售出时间。
    outbound = sold_outbound_time(sale_time) if sale_time is not None else _outbound_key()
    return _outbound_ordering(sort_desc, outbound, Account.inventory_entry_at, Order.id)


def list_orders(
    session: Session, *, order_type: str | None = None, status: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    pool_id: int | None = None,
    keyword: str | None = None,
    order_no: str | None = None,
    inventory_operator_ids: list[int] | None = None,
    sale_operator_ids: list[int] | None = None,
    business_mode: str | None = None,
    game_type: str | None = None,
    account_status: str | None = None,
    allocation_status: AllocationStatus | None = None,
    sort_desc: bool | None = None,
    limit: int | None = 100,
    offset: int = 0,
    user: CurrentUser | None = None,
    mine: bool = False,
    include_summary: bool = False,
) -> OrderPage:
    stmt = order_list_statement(
        # 同时读取卡片时先保留所有类型和状态，其余条件和权限在分润判定前生效。
        order_type=None if include_summary else order_type,
        status=None if include_summary else status, trade_date_from=trade_date_from,
        trade_date_to=trade_date_to, pool_id=pool_id,
        keyword=None if order_no and keyword and keyword.strip().upper() == order_no else keyword,
        order_no=order_no, inventory_operator_ids=inventory_operator_ids,
        sale_operator_ids=sale_operator_ids, business_mode=business_mode, game_type=game_type,
        account_status=account_status, user=user, mine=mine, session=session,
    )
    allocations = None
    matched = None
    if allocation_status is not None:
        allocations = LedgerAllocations()
        # 窄列候选先按台账顺序排列，后续分润判定和卡片过滤均保持此顺序。
        candidates = stmt
        sale_date = sale_time = None
        if sort_desc is not None:
            sale = ledger_sale()
            candidates = candidates.outerjoin(sale, true())
            sale_date, sale_time = sale.c.occurred_on, sale.c.sold_at
        matched = matching_allocation_orders(
            session, candidates.order_by(*_ledger_ordering(sort_desc, sale_time)), allocation_status,
            basis=allocations, sale_date_column=sale_date,
        )

    summary = None
    if include_summary:
        summary = summarize_ledger(session, stmt, matched=matched, order_type=order_type, user=user, mine=mine)
        if matched is None:
            stmt = restrict_ledger_rows(stmt, order_type, status)
        elif order_type or status:
            statuses = order_status_values(status)
            matched = [order for order in matched
                       if (not order_type or order.order_type == order_type)
                       and (not statuses or order.status in statuses)]

    if matched is not None:
        total = len(matched)
        end = offset + limit if limit is not None else None
        page_ids = [row.id for row in matched[offset:end]]
        if not page_ids:
            return OrderPage([], total, allocations, summary)
        # 回查沿用原权限和筛选条件，仅传本页编号。按候选顺序还原，避免再次计算出库时间。
        by_id = {order.id: order for order in session.scalars(stmt.where(order_id_in(Order.id, page_ids)))}
        orders = [by_id[oid] for oid in page_ids if oid in by_id]
        return OrderPage(orders, total, allocations, summary)

    # 默认台账按整批售出事件排序。精确查询仍用索引点查，避免扫描无关订单。
    bulk = sort_desc is not None and not any((
        order_type, status, trade_date_from, trade_date_to, pool_id, keyword, order_no,
        inventory_operator_ids, sale_operator_ids, business_mode, game_type, account_status, mine,
    )) and (user is None or user.is_admin or user.owner_scope == "ALL")
    if bulk:
        sales, outbound = _bulk_outbound_key()
        page = stmt.outerjoin(sales, sales.c.order_id == Order.id).order_by(
            *_outbound_ordering(sort_desc, outbound, Account.inventory_entry_at, Order.id)
        )
    else:
        outbound = _outbound_key() if sort_desc is not None else None
        page = stmt.order_by(*_ledger_ordering(sort_desc))
    page = page.limit(limit).offset(offset)
    if offset or bulk:
        # 只在定位页面后读取快照，外层复用排序键。
        fields = (Order.trade_date,) if sort_desc is None else (outbound, Account.inventory_entry_at)
        keys = page.with_only_columns(Order.id, *fields, maintain_column_froms=True).subquery()
        ordering = (
            (keys.c.trade_date.desc(), keys.c.id.desc()) if sort_desc is None else
            _outbound_ordering(sort_desc, keys.c.ledger_outbound, keys.c.inventory_entry_at, keys.c.id)
        )
        page = select(Order).join(keys, keys.c.id == Order.id).order_by(*ordering)
    if bulk and not offset and limit and summary is None:
        # 首屏总数与列表共用一次往返。独立计数不关联外层订单，不重复出库排序。
        count = stmt.with_only_columns(func.count(Order.id), maintain_column_froms=True).correlate(None)
        rows = session.execute(page.add_columns(count.scalar_subquery())).unique().all()
        return OrderPage([row[0] for row in rows], rows[0][1] if rows else 0, allocations, summary)
    orders = list(session.scalars(page).unique().all())
    # 非空短页已到末尾。越界空页无法从 offset 推算真实总数。
    if summary is not None:
        # 汇总的状态桶已按相同权限、订单类型和筛选条件分组，空页也可复用。
        counts = summary["status_counts"]
        statuses = order_status_values(status)
        total = sum(counts.get(key, 0) for key in statuses) if statuses else summary["total_count"]
    elif (limit is None or len(orders) < limit) and (orders or not offset):
        total = offset + len(orders)
    else:
        total = session.scalar(stmt.with_only_columns(func.count(Order.id), maintain_column_froms=True)) or 0
    return OrderPage(orders, total, allocations, summary)
