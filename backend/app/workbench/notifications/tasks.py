"""工作台待办过滤及当前页业务状态。已读与办理状态相互独立。"""
from datetime import date

from sqlalchemy import String, and_, cast, false, func, or_, select

from app.business.installments.collections.followups import active_followups
from app.business.installments.collections.promises import missed_promises
from app.business.inventory.stock_scope import inventory_ledger_query
from app.business.profit_allocation.ledger_status import matching_allocation_orders
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, PROFIT_REMOVED
from app.domain.foundation import AuditLog
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from app.shared.orders.amount_scope import complete_amount_scope
from app.shared.scope import order_scope_filter
from .inventory import mask_inventory_costs
from .visibility import visibility_filter
from .service import DEPOSIT_OUTSTANDING, FOLLOWUPS, INSTALLMENT_FOLLOWUP, INSTALLMENT_MISSED, INVENTORY_AGING, PERIODS, PROFIT_TYPES


def inventory_source():
    return and_(cast(Account.id, String) == Notification.entity_id,
                func.starts_with(Notification.message, "订单 " + Order.order_no + " · "))


def pending_tasks(db, user, base, pending_numbers, present, *, config=None):
    """先限定可见记录，再按业务对象去重，最后才使用消息游标。"""
    kind, key = Notification.notification_type, Notification.entity_id
    # present 来自同一接收人的类型查询。不存在的类型无需构造对应业务子查询。
    conditions = []
    if "PROOF_NOTIFY" in present:
        conditions.append(kind == "PROOF_NOTIFY")
    if pending_numbers:
        conditions.append(and_(kind == PROFIT_PENDING, key.in_(pending_numbers)))
    inventory = false()
    if INVENTORY_AGING in present and user.has("inventory.read"):
        accounts = inventory_ledger_query(db, user).with_only_columns(Account.id).where(inventory_source())
        inventory = and_(kind == INVENTORY_AGING, Notification.entity_type == "account", accounts.exists())
    # 押金、期次和跟进在可见范围子查询内同时判断未办状态，避免重复关联业务表。
    if DEPOSIT_OUTSTANDING in present:
        conditions.append(kind == DEPOSIT_OUTSTANDING)
    periods = present.intersection(PERIODS)
    if periods and user.has("installment.read"):
        conditions.append(kind.in_(periods))
    if user.has("installment.read") and INSTALLMENT_FOLLOWUP in present:
        conditions.append(kind == INSTALLMENT_FOLLOWUP)
    if user.has("installment.read") and INSTALLMENT_MISSED in present:
        missed = [str(log.id) for log, _, _ in missed_promises(db, user, date.today())]
        conditions.append(and_(kind == INSTALLMENT_MISSED, key.in_(missed)))
    other_kinds = present - {INVENTORY_AGING}
    if not conditions and INVENTORY_AGING not in present:
        return select(Notification).where(false())
    other = and_(visibility_filter(db, user, config=config, category="todo", present=other_kinds, pending_only=True),
                 or_(false(), *conditions)) if conditions else false()
    latest = base.where(or_(inventory, other)).with_only_columns(func.max(Notification.id)).group_by(
        Notification.entity_type, key).correlate(None)
    # latest 已包含收件人、权限和待办条件，按主键取回时无需重复展开。
    return select(Notification).where(Notification.id.in_(latest))


def _page_entity_ids(items, kinds):
    """只用当前页的规范整数键缩小候选集，历史文本仍按原关联条件匹配。"""
    keys = set()
    for item in items:
        if item.notification_type not in kinds:
            continue
        raw = item.entity_id
        if not raw or len(raw) > 11 or not raw.removeprefix("-").isascii() or not raw.removeprefix("-").isdigit():
            continue
        number = int(raw)
        if -(2**31) <= number < 2**31 and str(number) == raw:
            keys.add(number)
    return sorted(keys)


def _describe_inventory(db, user, by_id):
    # 当前订单状态和历史成本权限必须匹配同一个库存、同一个来源订单。
    allowed = set()
    stmt = select(Notification.id, Order.id, Order.status, Account.status, complete_amount_scope(user)).select_from(Notification).join(
        Account, cast(Account.id, String) == Notification.entity_id).join(Order, Order.account_id == Account.id).where(
        Account.id.in_(_page_entity_ids(by_id.values(), {INVENTORY_AGING})),
        Notification.id.in_(list(by_id)), Notification.notification_type == INVENTORY_AGING, inventory_source())
    scope = order_scope_filter(user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    for notice, order_id, status, stock, can_show_cost in db.execute(stmt):
        if can_show_cost:
            allowed.add(notice)
        item = by_id[notice]
        if user.has("order.read"):
            item.inventory_order_id = order_id
        if status == "COMPLETED" or stock == "SOLD":
            item.completed_label = "已售出"
        elif status == "CANCELLED" or stock == "VOID":
            item.completed_label = "已出库"
    mask_inventory_costs(by_id.values(), allowed)


def _describe_deposits(db, items):
    keys = _page_entity_ids(items, {DEPOSIT_OUTSTANDING})
    stmt = select(Deposit.id, Deposit.ledger_type, Deposit.status, Deposit.paid_amount,
                  Deposit.returned_amount, Deposit.lost_amount).where(Deposit.id.in_(keys))
    records = {str(row.id): row for row in db.execute(stmt)}
    for item in items:
        if item.notification_type == DEPOSIT_OUTSTANDING and (row := records.get(item.entity_id)):
            item.deposit_ledger = row.ledger_type
            if row.status == "CANCELLED":
                item.completed_label = "已取消"
            elif row.paid_amount == row.returned_amount + row.lost_amount:
                item.completed_label = "已退回" if not row.lost_amount else "已核损" if not row.returned_amount else "已结清"


def _describe_periods(db, by_id):
    stmt = select(
        Notification.id, Installment.inst_no, Installment.status,
        InstallmentSchedule.received_amount, InstallmentSchedule.waived_amount, InstallmentSchedule.due_amount,
    ).select_from(
        Notification).join(InstallmentSchedule, cast(InstallmentSchedule.id, String) == Notification.entity_id).join(
        Installment, Installment.id == InstallmentSchedule.installment_id).where(
        InstallmentSchedule.id.in_(_page_entity_ids(by_id.values(), PERIODS)),
        Notification.id.in_(list(by_id)), Notification.notification_type.in_(PERIODS))
    for notice, number, status, received, waived, due in db.execute(stmt):
        item = by_id[notice]
        item.contract_no = number
        if received >= due:
            item.completed_label = "已收款"
        elif received + waived >= due:
            item.completed_label = "已减免" if not received else "已结清"
        elif status not in FOLLOWUP_STATUSES:
            item.completed_label = "已取消" if status == "CANCELLED" else "已结案"


def _describe_followups(db, user, by_id, kinds, *, todo):
    # 合约号和跟进状态一次取回，仅返回当前页的数据。待办已在分页前判定。
    active = false()
    if not todo and INSTALLMENT_FOLLOWUP in kinds:
        ids = active_followups(db, user).with_only_columns(AuditLog.id).correlate(None)
        active = AuditLog.id.in_(ids)
    missed = set()
    if not todo and INSTALLMENT_MISSED in kinds:
        missed = {str(log.id) for log, _, _ in missed_promises(db, user, date.today())}
    stmt = select(Notification.id, Installment.inst_no, active).select_from(Notification).join(
        AuditLog, cast(AuditLog.id, String) == Notification.entity_id).join(
        Installment, cast(Installment.id, String) == AuditLog.entity_id).where(
        AuditLog.id.in_(_page_entity_ids(by_id.values(), FOLLOWUPS)),
        Notification.id.in_(list(by_id)), Notification.notification_type.in_(FOLLOWUPS))
    for notice, number, is_active in db.execute(stmt):
        item = by_id[notice]
        item.contract_no = number
        if item.notification_type == INSTALLMENT_MISSED:
            is_active = item.entity_id in missed
        if not todo and not is_active:
            item.completed_label = "已处理"


def _describe_profit(db, user, items, allocation_by_number):
    numbers = {item.entity_id for item in items if item.notification_type == PROFIT_PENDING}
    missing = numbers - allocation_by_number.keys()
    allocated = {number: allocation_by_number[number] for number in numbers if allocation_by_number.get(number) is not None}
    if missing:
        allocated.update((row.order_no, row.id) for row in matching_allocation_orders(
            db, select(Order).where(Order.order_no.in_(missing)), "allocated"))
    targets = {item.entity_id for item in items if item.notification_type in (PROFIT_ALLOCATED, PROFIT_REMOVED)}
    if targets and user.can_view_order_allocation():
        # 收件箱已按来源订单范围过滤，仅为可查看整单分润的用户提供直达入口。
        links = dict(db.execute(select(Order.order_no, Order.id).where(Order.order_no.in_(targets))).all())
        for item in items:
            if item.notification_type in (PROFIT_ALLOCATED, PROFIT_REMOVED):
                item.allocated_order_id = links.get(item.entity_id)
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
        scope = order_scope_filter(user, session)
        if scope is not None:
            orders = orders.where(scope)
        order_ids = {number: (order, account) for number, order, account in session.execute(orders)}
        for item in proofs:
            item.proof_order_id, item.proof_account_id = order_ids.get(item.entity_id, (None, None))


def describe_tasks(db, user, items, *, todo=False, allocation_by_number=None):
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
        _describe_followups(db, user, by_id, kinds, todo=todo)
    if not todo and kinds.intersection(PROFIT_TYPES):
        _describe_profit(db, user, items, allocation_by_number or {})
    if "PROOF_NOTIFY" in kinds:
        _describe_proofs(db, user, items)
