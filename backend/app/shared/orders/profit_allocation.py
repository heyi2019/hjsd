"""分润入口资格：普通售出及分期结束状态使用同一口径。"""
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.domain.enums import InstallmentStatus, OrderStatus
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order


def allocation_block_reason(order_status: str, installment_status: str | None) -> str | None:
    if installment_status and installment_status != InstallmentStatus.CANCELLED.value:
        if installment_status not in {
            InstallmentStatus.SETTLED.value, InstallmentStatus.DELIVERED.value, InstallmentStatus.CLOSED.value,
        }:
            return "分期结束后才能配置分润"
        if order_status in {OrderStatus.INSTALLMENT.value, OrderStatus.COMPLETED.value}:
            return None
    elif order_status == OrderStatus.COMPLETED.value:
        return None
    if order_status == OrderStatus.INSTALLMENT.value:
        return "分期结束后才能配置分润"
    return "订单售出完成后才能配置分润"


def order_allocation_block_reason(session: Session, order: Order) -> str | None:
    status = session.scalar(
        select(Installment.status)
        .where(Installment.order_id == order.id, Installment.status != InstallmentStatus.CANCELLED.value)
        .order_by(Installment.id.desc()).limit(1)
    )
    return allocation_block_reason(order.status, status)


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
    return {order.id: allocation_block_reason(order.status, statuses.get(order.id)) for order in orders}
