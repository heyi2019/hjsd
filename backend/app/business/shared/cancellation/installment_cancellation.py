"""分期合约取消条件，供订单详情、分期操作与锁内写入校验共用。"""
from __future__ import annotations

from app.domain.enums import InstallmentStatus, OrderStatus

CANCELLABLE_INSTALLMENT_STATUSES = frozenset({
    InstallmentStatus.PENDING.value,
    InstallmentStatus.ACTIVE.value,
    InstallmentStatus.OVERDUE.value,
})
CANCELLABLE_ORDER_STATUSES = frozenset({OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value})
