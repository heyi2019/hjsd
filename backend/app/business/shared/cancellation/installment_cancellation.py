"""分期合约取消条件，供订单详情、分期操作与锁内写入校验共用。"""
from __future__ import annotations

from app.domain.enums import InstallmentStatus, OrderStatus

CANCELLABLE_INSTALLMENT_STATUSES = frozenset({
    InstallmentStatus.PENDING.value,
    InstallmentStatus.ACTIVE.value,
    InstallmentStatus.OVERDUE.value,
})
CANCELLABLE_ORDER_STATUSES = frozenset({OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value})


def installment_cancel_block_reason(order_status: str, status: str | None, inst_no: str | None) -> str | None:
    """台账行与订单详情展示同一个取消条件，写入仍在锁内复核。"""
    if status is None or status == InstallmentStatus.CANCELLED.value:
        return "未找到可取消的分期合约" if order_status == OrderStatus.INSTALLMENT.value else None
    if status not in CANCELLABLE_INSTALLMENT_STATUSES or order_status not in CANCELLABLE_ORDER_STATUSES:
        return f"合约 {inst_no} 当前状态不能取消"
    return None
