"""工作台同步时，只自动处理当前接收人仍可见且业务已完成的未读提醒。"""
from datetime import timedelta

from sqlalchemy import String, and_, cast, func, or_, select
from app.business.profit_allocation.ledger_status import matching_allocation_orders
from app.business.profit_allocation.notifications import PROFIT_PENDING
from app.core.time import now_second
from app.domain.trade_models.order import Order
from app.shared.notification_rules import accepts, audience_filter, rule_for
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_INVENTORY_READ, PERM_DEPOSIT_READ, PERM_INSTALLMENT_READ
from app.domain.enums import InventoryStatus
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.installment import InstallmentSchedule
from app.shared.audit import record_audit
from app.shared.orders.installment_amounts import period_unpaid
from ._writes import ReminderSync, add_numbered_notifications
from .visibility import can_receive_profit, visibility_filter
from .service import DEPOSIT_OUTSTANDING, INSTALLMENT_DUE, INSTALLMENT_OVERDUE, INVENTORY_AGING, mark_read_batch


def resolve_completed_reminders(db: Session, user: CurrentUser, *, sync: ReminderSync | None = None) -> int:
    if not user.has_any((PERM_INVENTORY_READ, PERM_DEPOSIT_READ, "deposit.read.studio", PERM_INSTALLMENT_READ)) and not can_receive_profit(user):
        return 0
    rules = (sync or ReminderSync()).rules(db, user.id)
    matches = []
    pending = rule_for(rules, "profit_pending")
    if pending.get("autoRead") and can_receive_profit(user) and user.can_view_order_allocation():
        notices = select(Notification.entity_id).where(
            Notification.recipient_user_id == user.id, Notification.notification_type == PROFIT_PENDING,
            Notification.read_at.is_(None), visibility_filter(db, user, config=rules, category="sale"),
        )
        confirmed = matching_allocation_orders(db, select(Order).where(Order.order_no.in_(notices)),
                                               "allocated", reminder_config=rules)
        matches.append(and_(Notification.notification_type == PROFIT_PENDING,
                            Notification.entity_id.in_([order.order_no for order in confirmed])))
    if rules["auto_read_inventory"]:
        departed = select(cast(Account.id, String)).where(
            Account.inventory_status == InventoryStatus.OUT_OF_STOCK.value,
        )
        matches.append(and_(Notification.notification_type == INVENTORY_AGING,
                            Notification.entity_id.in_(departed)))
    if rules["auto_read_installment"]:
        paid = select(cast(InstallmentSchedule.id, String)).where(
            ~period_unpaid(InstallmentSchedule),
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

    rows = db.execute(select(Notification.id, Notification.notification_no, Notification.notification_type).where(
        Notification.recipient_user_id == user.id, Notification.read_at.is_(None),
        or_(*matches), visibility_filter(db, user, config=rules),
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


def repeat_pending_allocations(db: Session, user: CurrentUser, sync: ReminderSync) -> int:
    if not can_receive_profit(user) or not user.can_view_order_allocation():
        return 0
    config = sync.rules(db, user.id)
    rule = rule_for(config, "profit_pending")
    if not rule.get("repeat") or not config["profit_pending_enabled"] or not accepts(rule, user):
        return 0
    latest = select(func.max(Notification.id)).where(
        Notification.recipient_user_id == user.id, Notification.notification_type == PROFIT_PENDING,
        Notification.entity_type == "order",
    ).group_by(Notification.entity_id)
    rows = db.scalars(select(Notification).where(
        Notification.id.in_(latest), Notification.read_at <= now_second() - timedelta(days=rule["repeat"]),
        visibility_filter(db, user, config=config, category="sale"),
    )).all()
    if not rows:
        return 0
    by_number = {item.entity_id: item.message for item in rows}
    candidates = select(Order).where(Order.order_no.in_(by_number))
    candidates = candidates.where(audience_filter(rule, user, Order.owner_id == user.id))
    pending = matching_allocation_orders(db, candidates, "pending", reminder_config=config)
    return add_numbered_notifications(db, user_id=user.id, notification_type=PROFIT_PENDING,
                                      title="订单分润待配置", entity_type="order",
                                      records=[(order.order_no, by_number[order.order_no]) for order in pending])
