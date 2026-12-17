"""按押金台账资金账户权限同步未退提醒。"""
from datetime import date, timedelta

from sqlalchemy import String, cast, exists, or_, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_DEPOSIT_READ
from app.domain.enums import DepositStatus
from app.domain.notifications import Notification
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.deposit_amounts import outstanding_deposit_amount
from app.shared.scope import visible_pool_ids
from app.shared.reminder_config import read_reminder_config
from ._writes import add_numbered_notifications, lock_recipient
from .service import DEPOSIT_OUTSTANDING


def visible_deposits(user: CurrentUser):
    pools = visible_pool_ids(user)
    ledgers = [kind for kind, code in (("BUSINESS", PERM_DEPOSIT_READ), ("STUDIO", "deposit.read.studio")) if user.has(code)]
    stmt = select(Deposit).where(Deposit.ledger_type.in_(ledgers))
    return stmt if pools is None else stmt.where(Deposit.pool_id.in_(pools))


def sync_deposit_notifications_for_user(db: Session, user: CurrentUser, *, as_of: date | None = None) -> int:
    if not user.has_any((PERM_DEPOSIT_READ, "deposit.read.studio")):
        return 0
    config = read_reminder_config(db)
    today = as_of or date.today()
    triggers = []
    if days := config["deposit_overdue_days"]:
        triggers.append(Deposit.expected_release_on <= today - timedelta(days=days))
    if days := config["deposit_holding_days"]:
        triggers.append(Deposit.expected_release_on.is_(None) & (Deposit.paid_on <= today - timedelta(days=days)))
    if not triggers:
        return 0
    lock_recipient(db, user.id)
    notified = exists(select(Notification.id).where(
        Notification.recipient_user_id == user.id, Notification.notification_type == DEPOSIT_OUTSTANDING,
        Notification.entity_type == "deposit", Notification.entity_id == cast(Deposit.id, String),
    ))
    stmt = visible_deposits(user).where(
        Deposit.status.in_([DepositStatus.PAID.value, DepositStatus.PARTIALLY_RETURNED.value, DepositStatus.PARTIALLY_LOST.value]),
        Deposit.paid_amount > Deposit.returned_amount + Deposit.lost_amount,
        or_(*triggers), ~notified,
    ).order_by(Deposit.id)
    if config["deposit_creator_only"]:
        stmt = stmt.where(Deposit.created_by == user.username)
    records = []
    for row in db.scalars(stmt):
        balance = outstanding_deposit_amount(row.paid_amount, row.returned_amount, row.lost_amount)
        timing = f"预计退回日 {row.expected_release_on}" if row.expected_release_on else f"支付日 {row.paid_on}"
        records.append((str(row.id), f"押金 #{row.id} · {timing} · 仍在押 {balance}"))
    return add_numbered_notifications(db, user_id=user.id, notification_type=DEPOSIT_OUTSTANDING,
                                      title="押金未退提醒", entity_type="deposit", records=records)
