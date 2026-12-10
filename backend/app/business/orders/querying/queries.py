"""business.orders.queries：订单列表与计数查询（ORD-01）。
"""

from __future__ import annotations

from datetime import date
from app.business.profit_allocation.ledger_status import AllocationStatus
from app.core.security import CurrentUser
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.domain.trade_models.order import Order
from app.domain.trade_models.account import Account
from .filters import order_list_statement
from .outbound_time import outbound_time_expression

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
) -> list[Order]:
    stmt = order_list_statement(
        order_type=order_type, status=status, trade_date_from=trade_date_from,
        trade_date_to=trade_date_to, owner_id=owner_id, pool_id=pool_id,
        keyword=keyword, inventory_operator_ids=inventory_operator_ids,
        sale_operator_ids=sale_operator_ids, business_mode=business_mode, game_type=game_type,
        account_status=account_status, allocation_status=allocation_status, user=user, mine=mine, session=session,
    )
    outbound = outbound_time_expression()
    ordering = (
        ((outbound.desc() if sort_desc else outbound.asc()).nullslast(), Account.inventory_entry_at.desc().nullslast(), Order.id.desc())
        if sort_desc is not None else (Order.trade_date.desc(), Order.id.desc())
    )
    return list(
        session.scalars(
            stmt.order_by(*ordering).limit(limit).offset(offset)
        ).unique().all()
    )


def count_orders(
    session: Session, *, order_type: str | None = None, status: str | None = None,
    trade_date_from: date | None = None, trade_date_to: date | None = None,
    owner_id: int | None = None, pool_id: int | None = None,
    keyword: str | None = None, inventory_operator_ids: list[int] | None = None,
    sale_operator_ids: list[int] | None = None, business_mode: str | None = None,
    game_type: str | None = None, account_status: str | None = None,
    allocation_status: AllocationStatus | None = None,
    user: CurrentUser | None = None, mine: bool = False,
) -> int:
    stmt = order_list_statement(
        order_type=order_type, status=status, trade_date_from=trade_date_from,
        trade_date_to=trade_date_to, owner_id=owner_id, pool_id=pool_id,
        keyword=keyword, inventory_operator_ids=inventory_operator_ids,
        sale_operator_ids=sale_operator_ids, business_mode=business_mode, game_type=game_type,
        account_status=account_status, allocation_status=allocation_status, user=user, mine=mine, session=session,
    )
    return int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
