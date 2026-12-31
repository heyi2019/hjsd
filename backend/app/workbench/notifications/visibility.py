"""消息列表、已读与自动提醒共用的业务可见范围。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import String, and_, cast, false, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB, aggregate_order_by
from sqlalchemy.orm import Session

from app.business.installments.collections.followups import visible_followups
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
from app.shared.orders.profit_allocation import allocation_date_expression
from app.shared.scope import owner_scope_filter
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
    pending_orders = visible_orders
    if cutoff is not None:
        allocation_day = allocation_date_expression()
        pending_orders = pending_orders.where(or_(allocation_day.is_(None), allocation_day >= cutoff))
    return and_(
        Notification.notification_type.in_(PROFIT_TYPES), Notification.entity_type == "order",
        Notification.entity_id.in_(visible_orders),
        or_(Notification.notification_type != PROFIT_PENDING,
            Notification.entity_id.in_(pending_orders) if user.can_view_order_allocation() else False),
    )


def visibility_filter(session: Session, user: CurrentUser, *, config: dict[str, Any] | None = None,
                      category: str | None = None):
    """分类已限定类型。未指定分类的同步、已读和总览仍检查全部类型。"""
    conditions = []
    if category not in CATEGORY_TYPES:
        category = None
        conditions.append(Notification.notification_type.notin_(RESTRICTED_TYPES))
    if category in (None, "funds"):
        conditions.append(_current_proof())
    if category in (None, "funds", "deposit"):
        deposits = visible_deposits(user).with_only_columns(cast(Deposit.id, String))
        conditions.append(and_(Notification.notification_type == DEPOSIT_OUTSTANDING,
                               Notification.entity_type == "deposit", Notification.entity_id.in_(deposits)))
    if category in (None, "inventory") and user.has(PERM_INVENTORY_READ):
        from app.business.inventory.visibility import account_visibility_filter
        accounts = select(cast(Account.id, String))
        scope = account_visibility_filter(session, user)
        if scope is not None:
            accounts = accounts.where(scope)
        conditions.append(and_(Notification.notification_type == INVENTORY_AGING,
                               Notification.entity_type == "account", Notification.entity_id.in_(accounts)))
    if category in (None, "sale", "contract"):
        order_scope = owner_scope_filter(Order.owner_id, user, session)
        if category != "contract":
            conditions.append(_visible_profit(session, user, order_scope, config))
        if category != "sale" and user.has(PERM_INSTALLMENT_READ):
            conditions.append(_visible_contract(session, user, order_scope))
    return or_(false(), *conditions)


def _visible_contract(session, user, order_scope):
    visible_schedules = select(cast(InstallmentSchedule.id, String)).join(
        Installment, Installment.id == InstallmentSchedule.installment_id,
    ).join(Order, Order.id == Installment.order_id)
    if order_scope is not None:
        visible_schedules = visible_schedules.where(order_scope)
    return or_(
        and_(Notification.notification_type == INSTALLMENT_MISSED,
             Notification.entity_type == "installment_followup",
             Notification.entity_id.in_(visible_promises(session, user).with_only_columns(cast(AuditLog.id, String)))),
        and_(Notification.notification_type == INSTALLMENT_FOLLOWUP,
             Notification.entity_type == "installment_followup",
             Notification.entity_id.in_(visible_followups(session, user).with_only_columns(cast(AuditLog.id, String)))),
        and_(Notification.notification_type.in_(PERIODS), Notification.entity_type == "installment_schedule", Notification.entity_id.in_(visible_schedules)),
    )
