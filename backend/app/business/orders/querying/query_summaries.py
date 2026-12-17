"""订单台账、数据中心和工作台的聚合查询。"""
from collections import Counter
from datetime import date

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from app.business.profit_allocation.ledger_status import AllocationStatus, matching_allocation_orders
from app.business.profit_allocation.terms import AllocationCandidate
from app.core.security import CurrentUser
from app.domain.parties import Customer
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.orders.order_filters import mine_order_condition, order_customer_ids
from app.shared.scope import owner_scope_filter
from .filters import order_list_statement


def personal_order_customer_count(
    session: Session, *, trade_date_from: date | None = None, trade_date_to: date | None = None,
    user: CurrentUser,
) -> int:
    stmt = select(func.count(Customer.id)).where(Customer.id.in_(order_customer_ids(
        session, trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=user, mine=True,
    )))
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
    visible_count = func.count(Order.id)
    stmt = order_list_statement(
        order_type=None,
        status=None,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        owner_id=None,
        pool_id=None,
        keyword=None,
        user=user,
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
    allocation_status: AllocationStatus | None = None,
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
    )
    matched = matching_allocation_orders(session, stmt, allocation_status) if allocation_status else None
    return summarize_ledger(session, stmt, matched=matched, order_type=order_type, user=user, mine=mine)


def summarize_ledger(
    session: Session, stmt: Select, *, matched: list[AllocationCandidate] | None, order_type: str | None,
    user: CurrentUser | None, mine: bool,
) -> dict[str, object]:
    """类型统计覆盖所有类型，状态统计仅限所选类型。空的分润命中集也直接统计。"""
    if matched is not None:
        groups = Counter((order.order_type, order.status) for order in matched)
        counts = ((kind, status, count) for (kind, status), count in groups.items())
    else:
        counts = session.execute(stmt.with_only_columns(
            Order.order_type,
            Order.status,
            func.count(Order.id),
            maintain_column_froms=True,
        ).group_by(Order.order_type, Order.status))

    type_counts: dict[str, int] = {}
    status_counts: dict[str, int] = {}
    for business_type, status, count in counts:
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
