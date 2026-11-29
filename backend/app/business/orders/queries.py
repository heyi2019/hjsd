"""business.orders.queries：订单列表与计数查询（ORD-01）。
"""

from __future__ import annotations

from datetime import date
from app.core.security import CurrentUser
from app.shared.scope import owner_scope_filter
from app.shared.order_access import register_order_customer_ids
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from .filters import mine_order_condition, order_list_statement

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
        account_status=account_status, user=user, mine=mine, session=session,
    )
    ordering = (
        (Order.id.desc(),) if sort_desc is True
        else (Order.id.asc(),) if sort_desc is False
        else (Order.trade_date.desc(), Order.id.desc())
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
    user: CurrentUser | None = None, mine: bool = False,
) -> int:
    stmt = order_list_statement(
        order_type=order_type, status=status, trade_date_from=trade_date_from,
        trade_date_to=trade_date_to, owner_id=owner_id, pool_id=pool_id,
        keyword=keyword, inventory_operator_ids=inventory_operator_ids,
        sale_operator_ids=sale_operator_ids, business_mode=business_mode, game_type=game_type,
        account_status=account_status, user=user, mine=mine, session=session,
    )
    return int(session.scalar(select(func.count()).select_from(stmt.subquery())) or 0)


def order_customer_ids(
    session: Session,
    *,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    mine: bool = False,
):
    """订单关联客户的去重查询，供工作台和客户列表共用。"""
    order_stmt = order_list_statement(
        order_type=None,
        status=None,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        owner_id=None,
        pool_id=None,
        keyword=None,
        user=user,
        mine=mine,
        session=session,
    ).with_only_columns(Order.id, maintain_column_froms=True).subquery()
    return (
        select(OrderCustomerRole.customer_id).distinct()
        .select_from(OrderCustomerRole)
        .join(order_stmt, order_stmt.c.id == OrderCustomerRole.order_id)
    )


def order_customer_count(
    session: Session, *, trade_date_from: date | None = None, trade_date_to: date | None = None,
    user: CurrentUser | None = None, mine: bool = False,
) -> int:
    stmt = select(func.count(Customer.id)).where(Customer.id.in_(order_customer_ids(
        session, trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=user, mine=mine,
    )))
    if user is not None:
        scope = owner_scope_filter(Customer.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    return int(session.scalar(stmt) or 0)


def order_status_counts(
    session: Session,
    *,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    mine: bool = False,
) -> dict[str, int]:
    """按订单状态一次聚合计数，供数据中心等使用。"""
    stmt = order_list_statement(
        order_type=None,
        status=None,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        owner_id=None,
        pool_id=None,
        keyword=None,
        user=user,
        mine=mine,
        session=session,
    ).with_only_columns(
        Order.status,
        func.count(Order.id),
        maintain_column_froms=True,
    ).group_by(Order.status)
    return {str(status): int(count) for status, count in session.execute(stmt).all()}


def workbench_order_counts(
    session: Session,
    *,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser,
) -> tuple[int, int]:
    """同一次订单聚合分别计算可见总量和本人操作量。"""
    scope = owner_scope_filter(Order.owner_id, user, session)
    visible_count = func.count(Order.id)
    if scope is not None:
        visible_count = visible_count.filter(scope)
    stmt = order_list_statement(
        order_type=None,
        status=None,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        owner_id=None,
        pool_id=None,
        keyword=None,
        user=None,
        mine=False,
        session=session,
    ).with_only_columns(
        visible_count,
        func.count(Order.id).filter(mine_order_condition(user.id)),
        maintain_column_froms=True,
    )
    total, personal = session.execute(stmt).one()
    return int(total), int(personal)


def order_ledger_summary(
    session: Session,
    *,
    order_type: str | None = None,
    business_mode: str | None = None,
    game_type: str | None = None,
    account_status: str | None = None,
    keyword: str | None = None,
    inventory_operator_ids: list[int] | None = None,
    sale_operator_ids: list[int] | None = None,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    mine: bool = False,
) -> dict[str, object]:
    """Aggregate ledger status cards and business-type counts under active filters."""
    stmt = order_list_statement(
        order_type=None,
        status=None,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        owner_id=None,
        pool_id=None,
        keyword=keyword,
        inventory_operator_ids=inventory_operator_ids,
        sale_operator_ids=sale_operator_ids,
        business_mode=business_mode,
        game_type=game_type,
        account_status=account_status,
        user=user,
        mine=mine,
        session=session,
    ).with_only_columns(
        Order.order_type,
        Order.status,
        func.count(Order.id),
        maintain_column_froms=True,
    ).group_by(Order.order_type, Order.status)

    type_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    for business_type, status, count in session.execute(stmt).all():
        count = int(count)
        type_counts[str(business_type)] = type_counts.get(str(business_type), 0) + count
        if order_type is None or business_type == order_type:
            status_counts[str(status)] = status_counts.get(str(status), 0) + count
    return {
        "total_count": sum(status_counts.values()),
        "in_progress_count": status_counts.get("ACTIVE", 0) + status_counts.get("INSTALLMENT", 0),
        "completed_count": status_counts.get("COMPLETED", 0),
        "cancelled_count": status_counts.get("CANCELLED", 0),
        "type_total": sum(type_counts.values()),
        "status_counts": status_counts,
        "type_counts": type_counts,
        "game_types": _visible_game_types(session, user=user, mine=mine),
    }


def _visible_game_types(session: Session, *, user: CurrentUser | None, mine: bool) -> list[str]:
    game_type = func.coalesce(Account.game_type, Order.account_snapshot["game_type"].as_string())
    stmt = order_list_statement(
        order_type=None,
        status=None,
        trade_date_from=None,
        trade_date_to=None,
        owner_id=None,
        pool_id=None,
        keyword=None,
        user=user,
        mine=mine,
        session=session,
    ).with_only_columns(game_type, maintain_column_froms=True).where(game_type.is_not(None)).distinct()
    return list(session.scalars(stmt.order_by(game_type)).all())


# 注册点到 shared：客户列表「我的订单」筛选经共享原语调用本实现，避免
# customers 反向依赖 orders。口径实现仍在本模块（单一权威），shared 只转发。
register_order_customer_ids(order_customer_ids)
