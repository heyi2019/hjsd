"""business.orders.queries：订单列表与计数查询（ORD-01）。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date
from app.business.profit_allocation.ledger_status import AllocationStatus, LedgerAllocations, matching_allocation_orders
from app.core.security import CurrentUser
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.domain.trade_models.order import Order
from app.domain.trade_models.account import Account
from .filters import order_list_statement
from .outbound_time import outbound_time_expression


@dataclass(frozen=True)
class OrderPage:
    orders: list[Order]
    total: int
    allocations: LedgerAllocations | None


def list_orders(
    session: Session, *, order_type: str | None = None, status: str | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    owner_id: int | None = None,
    pool_id: int | None = None,
    keyword: str | None = None,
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
) -> OrderPage:
    stmt = order_list_statement(
        order_type=order_type, status=status, trade_date_from=trade_date_from,
        trade_date_to=trade_date_to, owner_id=owner_id, pool_id=pool_id,
        keyword=keyword, inventory_operator_ids=inventory_operator_ids,
        sale_operator_ids=sale_operator_ids, business_mode=business_mode, game_type=game_type,
        account_status=account_status, user=user, mine=mine, session=session,
    )
    allocations = None
    total = None
    if allocation_status is not None:
        allocations = LedgerAllocations()
        matched = matching_allocation_orders(session, stmt, allocation_status, basis=allocations)
        # 权限与业务条件已在分页前生效。直接按命中订单计数，越界空页也保留总数。
        total = len(matched)
        if offset >= total:
            return OrderPage([], total, allocations)
        stmt = stmt.where(Order.id.in_([order.id for order in matched]))
    outbound = outbound_time_expression()
    ordering = (
        ((outbound.desc() if sort_desc else outbound.asc()).nullslast(), Account.inventory_entry_at.desc().nullslast(), Order.id.desc())
        if sort_desc is not None else (Order.trade_date.desc(), Order.id.desc())
    )
    orders = list(
        session.scalars(
            stmt.order_by(*ordering).limit(limit).offset(offset)
        ).unique().all()
    )
    if total is None:
        if limit is None and not offset:
            total = len(orders)
        else:
            total = session.scalar(stmt.with_only_columns(func.count(Order.id), maintain_column_froms=True)) or 0
    return OrderPage(orders, total, allocations)
