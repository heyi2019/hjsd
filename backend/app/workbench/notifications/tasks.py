"""工作台待办过滤及当前页业务状态。已读与办理状态相互独立。"""
from datetime import date

from sqlalchemy import String, and_, cast, func, or_, select

from app.business.installments.collections.followups import active_followups
from app.business.installments.collections.promises import missed_promises
from app.business.inventory.stock_scope import open_inventory_order
from app.business.profit_allocation.ledger_status import matching_allocation_orders
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, PROFIT_REMOVED
from app.domain.foundation import AuditLog
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_amounts import period_unpaid
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from app.shared.scope import owner_scope_filter
from .service import DEPOSIT_OUTSTANDING, FOLLOWUPS, INSTALLMENT_FOLLOWUP, INSTALLMENT_MISSED, INVENTORY_AGING, PERIODS, PROFIT_TYPES


def inventory_source():
    return and_(cast(Account.id, String) == Notification.entity_id,
                func.starts_with(Notification.message, "订单 " + Order.order_no + " · "))


def pending_tasks(db, user, base, config):
    """先限定可见记录，再按业务对象去重，最后才使用消息游标。"""
    kind, key = Notification.notification_type, Notification.entity_id
    pending = matching_allocation_orders(db, select(Order).where(Order.order_no.in_(
        base.where(kind == PROFIT_PENDING).with_only_columns(key)
    )), "pending", reminder_config=config) if user.can_view_order_allocation() and config["profit_pending_latest_visible"] else []
    conditions = [
        kind == "PROOF_NOTIFY",
        and_(kind == PROFIT_PENDING, key.in_([row.order_no for row in pending])),
        and_(kind == INVENTORY_AGING, select(Account.id).join(Order, Order.account_id == Account.id).where(
            inventory_source(), open_inventory_order()).exists()),
        and_(kind == DEPOSIT_OUTSTANDING, key.in_(select(cast(Deposit.id, String)).where(
            Deposit.status != "CANCELLED", Deposit.paid_amount > Deposit.returned_amount + Deposit.lost_amount))),
        and_(kind.in_(PERIODS), key.in_(select(cast(InstallmentSchedule.id, String)).join(
            Installment, Installment.id == InstallmentSchedule.installment_id).where(
            Installment.status.in_(FOLLOWUP_STATUSES), period_unpaid(InstallmentSchedule)))),
    ]
    if user.has("installment.read"):
        conditions.append(and_(kind == INSTALLMENT_FOLLOWUP, key.in_(
            active_followups(db, user).with_only_columns(cast(AuditLog.id, String)))))
        if db.scalar(base.where(kind == INSTALLMENT_MISSED).with_only_columns(Notification.id).limit(1)):
            missed = [str(log.id) for log, _, _ in missed_promises(db, user, date.today())]
            conditions.append(and_(kind == INSTALLMENT_MISSED, key.in_(missed)))
    latest = base.where(or_(*conditions)).with_only_columns(func.max(Notification.id)).group_by(
        Notification.entity_type, key).correlate(None)
    return base.where(Notification.id.in_(latest))


def _describe_inventory(db, user, by_id):
    stmt = select(Notification.id, Order.id, Order.status, Account.status).select_from(Notification).join(
        Account, cast(Account.id, String) == Notification.entity_id).join(Order, Order.account_id == Account.id).where(
        Notification.id.in_(list(by_id)), Notification.notification_type == INVENTORY_AGING, inventory_source())
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    for notice, order_id, status, stock in db.execute(stmt):
        item = by_id[notice]
        if user.has("order.read"):
            item.inventory_order_id = order_id
        if status == "COMPLETED" or stock == "SOLD":
            item.completed_label = "已售出"
        elif status == "CANCELLED" or stock == "VOID":
            item.completed_label = "已出库"


def _describe_deposits(db, items):
    records = {str(row.id): row for row in db.scalars(select(Deposit).where(cast(Deposit.id, String).in_(
        [item.entity_id for item in items if item.notification_type == DEPOSIT_OUTSTANDING])))}
    for item in items:
        if item.notification_type == DEPOSIT_OUTSTANDING and (row := records.get(item.entity_id)):
            item.deposit_ledger = row.ledger_type
            if row.status == "CANCELLED":
                item.completed_label = "已取消"
            elif row.paid_amount == row.returned_amount + row.lost_amount:
                item.completed_label = "已退回" if not row.lost_amount else "已核损" if not row.returned_amount else "已结清"


def _describe_periods(db, by_id):
    stmt = select(Notification.id, Installment.inst_no, Installment.status, InstallmentSchedule).select_from(
        Notification).join(InstallmentSchedule, cast(InstallmentSchedule.id, String) == Notification.entity_id).join(
        Installment, Installment.id == InstallmentSchedule.installment_id).where(
        Notification.id.in_(list(by_id)), Notification.notification_type.in_(PERIODS))
    for notice, number, status, period in db.execute(stmt):
        item = by_id[notice]
        item.contract_no = number
        if period.received_amount >= period.due_amount:
            item.completed_label = "已收款"
        elif period.received_amount + period.waived_amount >= period.due_amount:
            item.completed_label = "已减免" if not period.received_amount else "已结清"
        elif status not in FOLLOWUP_STATUSES:
            item.completed_label = "已取消" if status == "CANCELLED" else "已结案"


def _describe_followups(db, user, by_id, kinds):
    active = {str(row) for row in db.scalars(active_followups(db, user).with_only_columns(AuditLog.id))}
    if INSTALLMENT_MISSED in kinds:
        active.update(str(log.id) for log, _, _ in missed_promises(db, user, date.today()))
    stmt = select(Notification.id, Installment.inst_no).select_from(Notification).join(
        AuditLog, cast(AuditLog.id, String) == Notification.entity_id).join(
        Installment, cast(Installment.id, String) == AuditLog.entity_id).where(
        Notification.id.in_(list(by_id)), Notification.notification_type.in_(FOLLOWUPS))
    for notice, number in db.execute(stmt):
        item = by_id[notice]
        item.contract_no = number
        if item.entity_id not in active:
            item.completed_label = "已处理"


def _describe_profit(db, user, items):
    numbers = [item.entity_id for item in items if item.notification_type == PROFIT_PENDING]
    allocated = {row.order_no: row.id for row in matching_allocation_orders(
        db, select(Order).where(Order.order_no.in_(numbers)), "allocated")} if numbers else {}
    for item in items:
        if item.notification_type == PROFIT_ALLOCATED or (item.notification_type == PROFIT_PENDING and item.entity_id in allocated):
            item.completed_label = "已分配"
            if item.notification_type == PROFIT_PENDING and user.has("order.read"):
                item.allocated_order_id = allocated[item.entity_id]
        elif item.notification_type == PROFIT_REMOVED:
            item.completed_label = "已移除"



def _describe_proofs(session, user, items):
    proofs = [item for item in items if item.notification_type == "PROOF_NOTIFY"]
    if proofs and user.has("order.read") and user.has("order.update"):
        orders = select(Cashflow.flow_no, Order.id, Order.account_id).join(Order, Order.id == Cashflow.order_id).where(
            Cashflow.flow_no.in_([item.entity_id for item in proofs]), Order.account_id.is_not(None),
        )
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            orders = orders.where(scope)
        order_ids = {number: (order, account) for number, order, account in session.execute(orders)}
        for item in proofs:
            item.proof_order_id, item.proof_account_id = order_ids.get(item.entity_id, (None, None))


def describe_tasks(db, user, items, *, todo=False):
    """输入仅限已通过 visibility_filter 的当前页，按业务类型批量取数。"""
    kinds = {item.notification_type for item in items}
    by_id = {item.id: item for item in items}
    if INVENTORY_AGING in kinds:
        _describe_inventory(db, user, by_id)
    if DEPOSIT_OUTSTANDING in kinds:
        _describe_deposits(db, items)
    if kinds.intersection(PERIODS):
        _describe_periods(db, by_id)
    if kinds.intersection(FOLLOWUPS):
        _describe_followups(db, user, by_id, kinds)
    if not todo and kinds.intersection(PROFIT_TYPES):
        _describe_profit(db, user, items)
    if "PROOF_NOTIFY" in kinds:
        _describe_proofs(db, user, items)
