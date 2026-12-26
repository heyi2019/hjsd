"""库存与分期占用，按相同的授权范围查询汇总与订单明细。"""
from datetime import date

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.business.inventory.stock_scope import in_stock_order_ids_query
from app.business.inventory.transit_cost import in_transit_cost_query, in_transit_cost_by_order_query
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction, InstallmentStatus, InventoryStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import non_deposit_cashflow_filter
from app.shared.scope import owner_scope_filter, visible_pool_ids


def _installment_orders_query(
    permitted_pools: list[int] | None, cutoff: date, order_scope,
):
    """未结束分期按单计算尚未收回的现金投入，已回本订单不抵减其他订单。"""
    net_paid = case((Cashflow.direction == Direction.OUT.value, Cashflow.amount), else_=-Cashflow.amount)
    per_order = (
        select(Order.id.label("order_id"), func.greatest(func.sum(net_paid), 0).label("occupied"))
        .select_from(Order)
        .join(Installment, Installment.order_id == Order.id)
        .outerjoin(Account, Account.id == Order.account_id)
        .join(Cashflow, Cashflow.order_id == Order.id)
        .where(
            Installment.status.in_((
                InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value,
                InstallmentStatus.OVERDUE.value, InstallmentStatus.DEFAULTED.value,
            )),
            Account.inventory_status.is_distinct_from(InventoryStatus.IN_STOCK.value),
            Cashflow.deleted_at.is_(None),
            Cashflow.occurred_on <= cutoff,
            Cashflow.source_type != CashflowSourceType.TRANSFER.value,
            non_deposit_cashflow_filter(),
        )
        .group_by(Order.id)
    )
    # 流水已通过外键归属账户，有账户权限限制时直接过滤流水。
    if permitted_pools is not None:
        per_order = per_order.where(Cashflow.pool_id.in_(permitted_pools))
    if order_scope is not None:
        per_order = per_order.where(order_scope)
    return per_order


def occupied_totals(permitted_pools, cutoff: date, stock_ids, order_scope):
    """返回两种占用的标量子查询，与可用余额在同一数据库快照内执行。"""
    inventory = in_transit_cost_query(stock_ids, pool_ids=permitted_pools)
    per_order = _installment_orders_query(permitted_pools, cutoff, order_scope).subquery()
    installments = select(func.coalesce(func.sum(per_order.c.occupied), 0))
    return inventory.scalar_subquery().label("in_transit_cost"), installments.scalar_subquery().label("installment_occupied")


def occupied_orders(session: Session, kind: str, *, user: CurrentUser):
    pools = visible_pool_ids(user)
    if kind == "transit":
        stock = in_stock_order_ids_query(session, user=user)
        rows = in_transit_cost_by_order_query(pool_ids=pools).where(Cashflow.order_id.in_(stock)).subquery()
        amount = rows.c.cost
    else:
        rows = _installment_orders_query(pools, date.today(), owner_scope_filter(Order.owner_id, user, session)).subquery()
        amount = rows.c.occupied
    stmt = (
        select(Order.id.label("order_id"), Order.order_no, amount.label("amount"))
        .join_from(rows, Order, Order.id == rows.c.order_id)
        .where(amount != 0)
        .order_by(amount.desc(), Order.order_no, Order.id)
    )
    items = session.execute(stmt).mappings().all()
    return {"items": items, "total_amount": to_money(sum(row.amount for row in items))}
