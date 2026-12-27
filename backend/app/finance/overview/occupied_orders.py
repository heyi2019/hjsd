"""库存与分期占用，按相同的授权范围查询汇总与订单明细。"""
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.inventory.stock_scope import in_stock_order_ids_query
from app.business.inventory.transit_cost import in_transit_cost_query, in_transit_cost_by_order_query
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, InstallmentStatus, InventoryStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.scope import owner_scope_filter, visible_pool_ids


def _installment_orders_query(
    permitted_pools: list[int] | None, cutoff: date, order_scope,
):
    """未结束分期按单计算尚未收回的现金投入，已回本订单不抵减其他订单。"""
    active_contract = select(Installment.id).where(
        Installment.order_id == Order.id,
        Installment.status.in_((
            InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value,
            InstallmentStatus.OVERDUE.value, InstallmentStatus.DEFAULTED.value,
        )),
    ).exists()
    per_order = (
        in_transit_cost_by_order_query(pool_ids=permitted_pools)
        .join_from(Cashflow, Order, Order.id == Cashflow.order_id)
        .outerjoin(Account, Account.id == Order.account_id)
        .where(
            active_contract,
            Account.inventory_status.is_distinct_from(InventoryStatus.IN_STOCK.value),
            Cashflow.occurred_on <= cutoff,
            Cashflow.source_type != CashflowSourceType.TRANSFER.value,
        )
    )
    if order_scope is not None:
        per_order = per_order.where(order_scope)
    costs = per_order.subquery()
    return select(costs.c.order_id, func.greatest(costs.c.cost, 0).label("occupied"))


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
