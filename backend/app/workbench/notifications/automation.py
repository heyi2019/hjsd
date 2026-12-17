"""工作台同步时，只自动处理当前接收人仍可见且业务已完成的未读提醒。"""
from sqlalchemy import String, and_, cast, or_, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_INVENTORY_READ, PERM_DEPOSIT_READ, PERM_INSTALLMENT_READ
from app.domain.enums import InventoryStatus
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.installment import InstallmentSchedule
from app.shared.audit import record_audit
from app.shared.reminder_config import read_reminder_config
from ._writes import lock_recipient
from .query import visibility_filter
from .service import DEPOSIT_OUTSTANDING, INSTALLMENT_DUE, INSTALLMENT_OVERDUE, INVENTORY_AGING, mark_read_batch


def resolve_completed_reminders(db: Session, user: CurrentUser) -> int:
    if not user.has_any((PERM_INVENTORY_READ, PERM_DEPOSIT_READ, "deposit.read.studio", PERM_INSTALLMENT_READ)):
        return 0
    rules = read_reminder_config(db)
    matches = []
    if rules["auto_read_inventory"]:
        departed = select(cast(Account.id, String)).where(
            Account.inventory_status == InventoryStatus.OUT_OF_STOCK.value,
        )
        matches.append(and_(Notification.notification_type == INVENTORY_AGING,
                            Notification.entity_id.in_(departed)))
    if rules["auto_read_installment"]:
        paid = select(cast(InstallmentSchedule.id, String)).where(
            InstallmentSchedule.received_amount + InstallmentSchedule.waived_amount >= InstallmentSchedule.due_amount,
        )
        matches.append(and_(Notification.notification_type.in_((INSTALLMENT_DUE, INSTALLMENT_OVERDUE)),
                            Notification.entity_id.in_(paid)))
    if rules["auto_read_deposit"]:
        cleared = select(cast(Deposit.id, String)).where(
            Deposit.paid_amount == Deposit.returned_amount + Deposit.lost_amount,
        )
        matches.append(and_(Notification.notification_type == DEPOSIT_OUTSTANDING,
                            Notification.entity_id.in_(cleared)))
    if not matches:
        return 0

    lock_recipient(db, user.id)
    rows = db.execute(select(Notification.id, Notification.notification_no, Notification.notification_type).where(
        Notification.recipient_user_id == user.id, Notification.read_at.is_(None),
        or_(*matches), visibility_filter(db, user),
    ).order_by(Notification.id)).all()
    if not rows:
        return 0
    ids = mark_read_batch(db, [row.id for row in rows], recipient_user_id=user.id, actor="system")
    grouped: dict[str, list[str]] = {}
    for row in rows:
        grouped.setdefault(row.notification_type, []).append(row.notification_no)
    record_audit(db, action="REMINDER_AUTO_READ", entity_type="notification_recipient",
                 entity_id=user.id, actor="system", reason="工作台同步时自动标记已完成事项",
                 after={"recipient": user.username, "count": len(ids), "notifications": grouped})
    return len(ids)
