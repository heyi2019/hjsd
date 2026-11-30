"""分期期次逾期标记。"""
from collections import Counter
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.enums import AuditAction, InstallmentStatus, ScheduleStatus
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.scope import owner_scope_filter


def mark_overdue(
    session: Session,
    *,
    as_of: date,
    actor: str = "system",
    user: CurrentUser | None = None,
) -> int:
    """按到期日实时标记逾期；已收满的期次不标记。"""
    pending_overdue = (
        select(InstallmentSchedule.id)
        .where(
            InstallmentSchedule.installment_id == Installment.id,
            InstallmentSchedule.due_on < as_of,
            InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount
            < InstallmentSchedule.due_amount,
            InstallmentSchedule.status != ScheduleStatus.OVERDUE.value,
        )
        .exists()
    )
    lock_stmt = (
        select(Installment)
        .join(Order, Order.id == Installment.order_id)
        .where(
            Installment.status.in_((InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value, InstallmentStatus.OVERDUE.value)),
            pending_overdue,
        )
        .order_by(Installment.id)
        .with_for_update(of=Installment)
        .execution_options(populate_existing=True)
    )
    if user is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            lock_stmt = lock_stmt.where(scope)
    locked = session.scalars(lock_stmt).all()
    if not locked:
        return 0
    installments = {item.id: item for item in locked}
    rows = session.scalars(
        select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id.in_(installments),
            InstallmentSchedule.due_on < as_of,
            InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount < InstallmentSchedule.due_amount,
            InstallmentSchedule.status != ScheduleStatus.OVERDUE.value,
        ).execution_options(populate_existing=True)
    ).all()
    count = len(rows)
    for row in rows:
        row.status = ScheduleStatus.OVERDUE.value
    if rows:
        # 一次性统计每个合约本次被标记的期数：原实现在合约循环里再扫一遍全量 rows，
        # 是 O(合约数 × 期次数)；Counter 单趟线性。
        overdue_counts = Counter(row.installment_id for row in rows)
        for installment_id, overdue_periods in overdue_counts.items():
            installment = installments.get(installment_id)
            if installment and installment.status in {
                InstallmentStatus.PENDING.value,
                InstallmentStatus.ACTIVE.value,
            }:
                installment.status = transition(
                    INSTALLMENT_TRANSITIONS,
                    installment.status,
                    "MARK_OVERDUE",
                    entity="分期合约",
                )
                installment.updated_by = actor
                record_audit(
                    session,
                    action=AuditAction.INSTALLMENT_OVERDUE,
                    entity_type="installment",
                    entity_id=installment.inst_no,
                    actor=actor,
                    after={
                        "status": installment.status,
                        "as_of": as_of.isoformat(),
                        "overdue_periods": overdue_periods,
                    },
                )
    session.flush()
    return count
