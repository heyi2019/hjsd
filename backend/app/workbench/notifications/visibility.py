"""消息列表、已读与自动提醒共用的业务可见范围。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import String, and_, cast, false, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB, aggregate_order_by
from sqlalchemy.orm import Session

from app.business.installments.collections.followups import active_followups, visible_followups
from app.business.installments.collections.promises import visible_promises
from app.business.profit_allocation.notifications import PROFIT_PENDING
from app.core.security import (
    CurrentUser, PERM_NOTIFICATION_PROFIT, PERM_INVENTORY_READ, PERM_ORDER_READ,
    PERM_INSTALLMENT_READ, PERM_REPORT_READ,
)
from app.domain.attachments import Attachment
from app.domain.foundation import AuditLog
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.shared.orders.installment_amounts import period_unpaid
from app.shared.orders.installment_overdue import FOLLOWUP_STATUSES
from app.shared.orders.profit_allocation import allocation_date_expression
from app.shared.scope import order_scope_filter
from app.shared.reminder_config import read_reminder_config
from .deposits import visible_deposits
from .service import (
    CATEGORY_TYPES, DEPOSIT_OUTSTANDING, INSTALLMENT_FOLLOWUP, INSTALLMENT_MISSED,
    INVENTORY_AGING, PERIODS, PROFIT_TYPES, RESTRICTED_TYPES,
)


def _current_proof():
    # 已更正、删除或已核实的流水不再提醒。消息正文不回显资金、账户和订单资料。
    files = select(func.jsonb_agg(aggregate_order_by(Attachment.id, Attachment.id))).where(
        Attachment.entity_type == "cashflow", Attachment.entity_id == Cashflow.flow_no,
        Attachment.deleted_at.is_(None), Attachment.content_type.like("image/%"),
    ).correlate(Cashflow).scalar_subquery()
    current_proof = select(Cashflow.id).join(AuditLog, and_(
        AuditLog.entity_type == "cashflow", AuditLog.entity_id == Cashflow.flow_no,
        AuditLog.action == "PROOF_NOTIFY",
    )).where(
        Cashflow.flow_no == Notification.entity_id, Cashflow.deleted_at.is_(None),
        AuditLog.after_json["notification_id"].as_integer() == Notification.id,
        AuditLog.after_json["amount"].as_string() == cast(Cashflow.amount, String),
        cast(AuditLog.after_json["attachment_ids"], JSONB) == func.coalesce(files, cast([], JSONB)),
    ).exists()
    return and_(Notification.notification_type == "PROOF_NOTIFY", Notification.entity_type == "cashflow", current_proof)


def can_receive_profit(user: CurrentUser) -> bool:
    return user.has(PERM_NOTIFICATION_PROFIT) and user.has_any((PERM_ORDER_READ, PERM_REPORT_READ))


def _visible_profit(session, user, order_scope, config):
    if not can_receive_profit(user):
        return False
    visible_orders = select(Order.order_no)
    if order_scope is not None:
        visible_orders = visible_orders.where(order_scope)
    cutoff = (config if config is not None else read_reminder_config(session))["profit_start_date"]
    pending_allowed = user.can_view_order_allocation()
    if pending_allowed and cutoff is not None:
        allocation_day = allocation_date_expression()
        pending_allowed = Notification.entity_id.in_(visible_orders.where(or_(allocation_day.is_(None), allocation_day >= cutoff)))
    return and_(
        Notification.notification_type.in_(PROFIT_TYPES), Notification.entity_type == "order",
        Notification.entity_id.in_(visible_orders),
        or_(Notification.notification_type != PROFIT_PENDING, pending_allowed),
    )


def visibility_filter(session: Session, user: CurrentUser, *, config: dict[str, Any] | None = None,
                      category: str | None = None, present: set[str] | None = None, pending_only: bool = False):
    """分类已限定类型。未指定分类的同步、已读和总览仍检查全部类型。"""
    conditions = []
    if category not in CATEGORY_TYPES:
        category = None
        conditions.append(Notification.notification_type.notin_(RESTRICTED_TYPES))
    # 未采集类型的已读、同步和分类路径保留全部检查。总览只能减少授权分支，
    # 受限消息永远不能落入普通消息分支，并发新增的类型至迟在刷新时出现。
    kinds = RESTRICTED_TYPES if present is None else present
    if category in (None, "funds") and "PROOF_NOTIFY" in kinds:
        conditions.append(_current_proof())
    if category in (None, "funds", "deposit") and DEPOSIT_OUTSTANDING in kinds:
        deposits = visible_deposits(user).with_only_columns(cast(Deposit.id, String))
        if pending_only:
            deposits = deposits.where(Deposit.status != "CANCELLED",
                                      Deposit.paid_amount > Deposit.returned_amount + Deposit.lost_amount)
        conditions.append(and_(Notification.notification_type == DEPOSIT_OUTSTANDING,
                               Notification.entity_type == "deposit", Notification.entity_id.in_(deposits)))
    if category in (None, "inventory") and INVENTORY_AGING in kinds and user.has(PERM_INVENTORY_READ):
        from app.business.inventory.visibility import account_visibility_filter
        accounts = select(cast(Account.id, String))
        scope = account_visibility_filter(session, user)
        if scope is not None:
            accounts = accounts.where(scope)
        conditions.append(and_(Notification.notification_type == INVENTORY_AGING,
                               Notification.entity_type == "account", Notification.entity_id.in_(accounts)))
    profit = category in (None, "sale") and not kinds.isdisjoint(PROFIT_TYPES)
    contract = category in (None, "contract") and user.has(PERM_INSTALLMENT_READ) and not kinds.isdisjoint(CATEGORY_TYPES["contract"])
    if profit or contract:
        order_scope = order_scope_filter(user, session)
        if profit:
            conditions.append(_visible_profit(session, user, order_scope, config))
        if contract:
            conditions.append(_visible_contract(session, user, order_scope, kinds, pending_only=pending_only))
    return or_(false(), *conditions)


def _visible_contract(session, user, order_scope, kinds, *, pending_only=False):
    conditions = []
    followups = active_followups if pending_only else visible_followups
    for kind, visible in ((INSTALLMENT_MISSED, visible_promises), (INSTALLMENT_FOLLOWUP, followups)):
        if kind in kinds:
            ids = visible(session, user).with_only_columns(cast(AuditLog.id, String))
            conditions.append(and_(Notification.notification_type == kind,
                                   Notification.entity_type == "installment_followup", Notification.entity_id.in_(ids)))
    if not kinds.isdisjoint(PERIODS):
        schedules = select(cast(InstallmentSchedule.id, String)).join(
            Installment, Installment.id == InstallmentSchedule.installment_id,
        ).join(Order, Order.id == Installment.order_id)
        if pending_only:
            schedules = schedules.where(Installment.status.in_(FOLLOWUP_STATUSES), period_unpaid(InstallmentSchedule))
        if order_scope is not None:
            schedules = schedules.where(order_scope)
        conditions.append(and_(Notification.notification_type.in_(PERIODS),
                               Notification.entity_type == "installment_schedule", Notification.entity_id.in_(schedules)))
    return or_(false(), *conditions)
