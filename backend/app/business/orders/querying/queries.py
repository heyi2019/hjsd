"""business.orders.queries：订单列表与计数查询（ORD-01）。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from app.business.profit_allocation.ledger_status import AllocationStatus, LedgerAllocations, matching_allocation_orders
from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.domain.trade_models.account import Account
from app.shared.orders.order_filters import order_id_in
from .filters import order_list_statement, order_status_values, restrict_ledger_rows
from .outbound_time import ledger_sale, outbound_time_expression, sold_outbound_time
from .query_summaries import summarize_ledger


@dataclass(frozen=True)
class OrderPage:
    orders: list[Order]
    total: int
    allocations: LedgerAllocations | None
    summary: dict[str, object] | None


def _ledger_ordering(sort_desc: bool | None, sale_time=None):
    if sort_desc is None:
        return Order.trade_date.desc(), Order.id.desc()
    # 代挂系统下架不参与分润，取消分润归期不改写台账售出时间。
    outbound = sold_outbound_time(sale_time) if sale_time is not None else outbound_time_expression()
    return (
        (outbound.desc() if sort_desc else outbound.asc()).nullslast(),
        Account.inventory_entry_at.desc().nullslast(), Order.id.desc(),
    )


def list_orders(
    session: Session, *, order_type: str | None = None, status: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    owner_id: int | None = None,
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
        trade_date_to=trade_date_to, owner_id=owner_id, pool_id=pool_id,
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

    page = stmt.order_by(*_ledger_ordering(sort_desc)).limit(limit).offset(offset)
    if offset:
        # 先在窄投影上定位深页，避免排序时携带快照等大字段。
        keys = page.with_only_columns(Order.id, maintain_column_froms=True).subquery()
        page = select(Order).join(keys, keys.c.id == Order.id)
        if sort_desc is not None:
            page = page.outerjoin(Account, Account.id == Order.account_id)
        page = page.order_by(*_ledger_ordering(sort_desc))
    orders = list(session.scalars(page).unique().all())
    # 非空短页已到末尾。越界空页无法从 offset 推算真实总数。
    if (limit is None or len(orders) < limit) and (orders or not offset):
        total = offset + len(orders)
    else:
        total = session.scalar(stmt.with_only_columns(func.count(Order.id), maintain_column_froms=True)) or 0
    return OrderPage(orders, total, allocations, summary)
