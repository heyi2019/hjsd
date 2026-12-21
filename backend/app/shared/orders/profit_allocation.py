"""分润入口资格：普通售出、分期结束和最终取消。"""
from collections.abc import Iterable
from datetime import date

from sqlalchemy import and_, case, exists, func, or_, select
from sqlalchemy.orm import Session

from app.domain.enums import AccountStatus, InstallmentStatus, InventoryStatus, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.order_profit_recognition import cancelled_profit_date_expression
from app.shared.orders.order_sale import recognized_sale_date_expression


def allocation_date_expression(*, sale_date=None):
    """最终取消按取消日归期。回库、代挂系统下架均不作为取消分润。"""
    retired = exists(select(Account.id).where(
        Account.id == Order.account_id, Account.status == AccountStatus.VOID.value,
        Account.inventory_status == InventoryStatus.OUT_OF_STOCK.value,
    ).correlate(Order))
    final = and_(
        Order.status == OrderStatus.CANCELLED.value,
        Order.form_extra["platform_unlist_scope"].as_string().is_(None),
        or_(Order.account_id.is_(None), retired),
    )
    return case((final, cancelled_profit_date_expression()),
                else_=recognized_sale_date_expression(sale_date=sale_date))


def allocation_dates(session: Session, order_ids: Iterable[int]) -> dict[int, date]:
    ids = list(order_ids)
    if not ids:
        return {}
    stmt = select(Order.id, allocation_date_expression()).where(order_id_in(Order.id, ids))
    return {oid: day for oid, day in session.execute(stmt) if day is not None}


def allocation_block_reason(order_status: str, installment_status: str | None, *,
                            final_with_profit: bool = False) -> str | None:
    if installment_status and installment_status != InstallmentStatus.CANCELLED.value:
        if installment_status not in {
            InstallmentStatus.SETTLED.value, InstallmentStatus.DELIVERED.value, InstallmentStatus.CLOSED.value,
        }:
            return "分期结束后才能配置分润"
        if order_status in {OrderStatus.INSTALLMENT.value, OrderStatus.COMPLETED.value}:
            return None
    elif order_status == OrderStatus.COMPLETED.value:
        return None
    if order_status == OrderStatus.CANCELLED.value:
        return None if final_with_profit else "最终取消且利润不为零才能配置分润"
    if order_status == OrderStatus.INSTALLMENT.value:
        return "分期结束后才能配置分润"
    return "订单售出完成后才能配置分润"


def order_allocation_block_reason(session: Session, order: Order) -> str | None:
    status = session.scalar(
        select(Installment.status)
        .where(Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value)
        .order_by(Installment.id.desc()).limit(1)
    )
    final = order.status == "CANCELLED" and order.id in allocation_dates(session, [order.id])
    return allocation_block_reason(order.status, status, final_with_profit=final and bool(
        order_cashflow_profit_by_order(session, order_ids=[order.id]).get(order.id)
    ))


def allocation_block_reasons(session: Session, orders: list[Order]) -> dict[int, str | None]:
    """批量计算订单分润资格，忽略已取消的历史分期合约。"""
    if not orders:
        return {}
    latest = (select(func.max(Installment.id)).where(
        Installment.order_id.in_([order.id for order in orders]),
        Installment.status != InstallmentStatus.CANCELLED.value,
    ).group_by(Installment.order_id))
    statuses = dict(session.execute(select(Installment.order_id, Installment.status).where(
        Installment.id.in_(latest),
    )).all())
    dates = allocation_dates(session, (order.id for order in orders if order.status == "CANCELLED"))
    profits = order_cashflow_profit_by_order(session, order_ids=dates) if dates else {}
    return {order.id: allocation_block_reason(order.status, statuses.get(order.id),
                                               final_with_profit=bool(profits.get(order.id))) for order in orders}
