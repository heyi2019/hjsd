"""订单台账、数据中心和工作台的聚合查询。"""
from collections import Counter
from datetime import date

from sqlalchemy import Select, func, null, select
from sqlalchemy.orm import Session

from app.business.profit_allocation.ledger_status import AllocationStatus, matching_allocation_orders
from app.business.profit_allocation.terms import AllocationCandidate
from app.core.security import PERM_CUSTOMER_READ, CurrentUser
from app.domain.parties import Customer, OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.order_sale import with_latest_posted_sale
from app.shared.orders.order_filters import mine_order_condition, scope_orders
from app.shared.scope import owner_scope_filter
from .filters import order_list_statement


def order_status_counts_query(
    session: Session,
    *,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    mine: bool = False,
) -> Select:
    """按订单状态一次聚合计数，供数据中心等使用。"""
    return order_list_statement(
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
        func.count(Order.id).label("quantity"),
        maintain_column_froms=True,
    ).group_by(Order.status)


def order_status_counts(
    session: Session,
    *,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser | None = None,
    mine: bool = False,
) -> dict[str, int]:
    """按订单状态一次聚合计数，供数据中心等使用。"""
    stmt = order_status_counts_query(
        session, trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=user, mine=mine,
    )
    return {str(status): int(count) for status, count in session.execute(stmt).all()}


def workbench_order_counts_query(
    session: Session,
    *,
    trade_date_from: date | None = None,
    trade_date_to: date | None = None,
    user: CurrentUser,
) -> Select:
    """复用同一批可见订单。客户在独立子查询中去重，避免多角色放大订单数。"""
    # 按可见订单选最新售出，避免对全库历史售出排序。无售出记录的订单也要各保留一行。
    mine = mine_order_condition(user.id, sale_operators=OrderEvent.operator_user_ids)
    stmt = select(Order.id, mine.label("mine"))
    scoped = scope_orders(stmt, session, user=user, mine=False,
                          trade_date_from=trade_date_from, trade_date_to=trade_date_to)
    visible = with_latest_posted_sale(scoped).cte("visible_orders")
    counts = select(func.count(visible.c.id).label("order_count"),
                    func.count(visible.c.id).filter(visible.c.mine).label("personal_orders"))
    if not user.has(PERM_CUSTOMER_READ):
        return counts.add_columns(null().label("customer_count"))

    customers = (
        select(func.count(Customer.id.distinct()))
        .join(OrderCustomerRole, OrderCustomerRole.customer_id == Customer.id)
        .join(visible, visible.c.id == OrderCustomerRole.order_id)
        .where(visible.c.mine)
    )
    scope = owner_scope_filter(Customer.owner_id, user, session)
    if scope is not None:
        customers = customers.where(scope)
    return counts.add_columns(customers.scalar_subquery().label("customer_count"))


def workbench_order_counts(
    session: Session, *, user: CurrentUser, trade_date_from: date | None = None, trade_date_to: date | None = None,
) -> tuple[int, int, int | None]:
    stmt = workbench_order_counts_query(session, user=user, trade_date_from=trade_date_from, trade_date_to=trade_date_to)
    total, personal, customers = session.execute(stmt).one()
    return total, personal, customers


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
