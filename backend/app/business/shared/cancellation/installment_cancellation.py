"""分期合约取消条件，供订单详情、分期操作与锁内写入校验共用。"""
from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import InstallmentStatus, OrderStatus
from app.domain.trade_models.installment import PendingInstallmentCancellation, PendingInstallmentPayment

CANCELLABLE_INSTALLMENT_STATUSES = frozenset({
    InstallmentStatus.PENDING.value,
    InstallmentStatus.ACTIVE.value,
    InstallmentStatus.OVERDUE.value,
})
CANCELLABLE_ORDER_STATUSES = frozenset({OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value})


def pending_cancellation_blocks(
    session: Session, installment_ids: Sequence[int], *, completing_id: int | None = None,
) -> dict[int, str]:
    """批量检查待补退款与待关联收款，完成申请时仅排除该申请自身。"""
    if not installment_ids:
        return {}
    cancellations = select(PendingInstallmentCancellation.installment_id).where(
        PendingInstallmentCancellation.installment_id.in_(installment_ids),
        PendingInstallmentCancellation.completed_result.is_(None),
        PendingInstallmentCancellation.cancelled.is_(False),
    )
    if completing_id is not None:
        cancellations = cancellations.where(PendingInstallmentCancellation.id != completing_id)
    payments = select(PendingInstallmentPayment.installment_id).where(
        PendingInstallmentPayment.installment_id.in_(installment_ids),
        PendingInstallmentPayment.pool_id.is_(None),
        PendingInstallmentPayment.cancelled.is_(False),
    )
    blocked = {key: "请先处理待补退款资料，再终止分期" for key in session.scalars(cancellations)}
    for key in session.scalars(payments):
        blocked.setdefault(key, "请先关联或取消待关联收款，再终止分期")
    return blocked
