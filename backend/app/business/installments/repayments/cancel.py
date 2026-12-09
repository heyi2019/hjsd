"""分期取消与冲销。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any
from app.shared.audit import record_audit
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType
from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.business.collaboration import create_cashflow
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.shared.operation_operators import upsert_operation_operators
from app.core.state_machine import INSTALLMENT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.business.shared.cancellation_model import apply_installment_cancellation_account_effect
from app.domain.enums import AuditAction, InstallmentStatus
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import PendingInstallmentPayment, PendingInstallmentCancellation
from .._shared import _merge_form_extra, configured_reason, get_installment, validate_refund_pool

def cancel_installment(
    session: Session,
    installment_id: int,
    *,
    cancelled_on: date,
    actor: str,
    reason: str | None,
    refund_amount: Decimal,
    refund_pool_id: int | None,
    form_extra: Mapping[str, Any] | None = None,
    form_extra_scope: str = "INSTCANCEL",
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    pending_cancellation_id: int | None = None,
) -> dict[str, Any]:
    """终止交付前分期并登记已收款的实际退款。"""
    context = {**(form_extra or {}), "cancelled_on": cancelled_on, "reason": reason, "refund_amount": refund_amount, "refund_pool_id": refund_pool_id, "operator_user_ids": operator_user_ids}
    text_reason = configured_reason(session, form_extra_scope, reason, context, "取消分期必须填写原因")
    installment = get_installment(session, installment_id, user, for_update=True)
    validate_refund_pool(session, refund_pool_id, user)
    pending_conditions = [PendingInstallmentCancellation.installment_id == installment.id,
                          PendingInstallmentCancellation.completed_result.is_(None), PendingInstallmentCancellation.cancelled.is_(False)]
    if pending_cancellation_id is not None:
        pending_conditions.append(PendingInstallmentCancellation.id != pending_cancellation_id)
    if session.scalar(select(PendingInstallmentCancellation.id).where(*pending_conditions).limit(1)) is not None:
        raise Conflict("请先处理待补退款资料，再终止分期")
    if session.scalar(select(PendingInstallmentPayment.id).where(
        PendingInstallmentPayment.installment_id == installment.id, PendingInstallmentPayment.pool_id.is_(None), PendingInstallmentPayment.cancelled.is_(False),
    ).limit(1)) is not None:
        raise Conflict("请先关联或取消待关联收款，再终止分期")
    cancellable = {
        InstallmentStatus.PENDING.value,
        InstallmentStatus.ACTIVE.value,
        InstallmentStatus.OVERDUE.value,
    }
    if installment.status not in cancellable:
        raise Conflict(
            f"合约 {installment.inst_no} 状态 {installment.status}，不能取消",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"inst_no": installment.inst_no, "status": installment.status},
        )

    order = session.get(Order, installment.order_id)
    if order is None:
        raise NotFound("分期合约所属订单不存在", details={"order_id": installment.order_id})
    if order.status not in {"ACTIVE", "INSTALLMENT"}:
        raise Conflict(
            f"订单 {order.order_no} 当前状态 {order.status}，不能取消分期",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"order_no": order.order_no, "status": order.status},
        )
    direct_cashflows = session.scalars(
        select(Cashflow)
        .where(
            Cashflow.order_id == order.id,
            Cashflow.category == "INSTALLMENT_PAYMENT",
            Cashflow.source_type == CashflowSourceType.INSTALLMENT.value,
            Cashflow.source_id == installment.inst_no,
        )
        .order_by(Cashflow.id)
    ).all()
    reversed_cashflow_nos = set(session.scalars(select(Cashflow.source_id).where(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.source_id.in_([flow.flow_no for flow in direct_cashflows]),
    )).all()) if direct_cashflows else set()
    paid = sum((to_money(flow.amount) for flow in direct_cashflows if flow.flow_no not in reversed_cashflow_nos), Decimal("0"))
    if paid != to_money(installment.paid_amount):
        raise Validation("分期收款记录与资金流水不一致，请先核对后再取消", details={"installment_id": installment.id})
    refund_amount = to_money(refund_amount)
    if refund_amount < 0 or refund_amount > paid:
        raise Validation("退款金额不能超过已收款金额", details={"paid_amount": str(paid)})
    if refund_amount > 0 and refund_pool_id is None:
        raise Validation("请选择退款账户", details={"field": "refund_pool_id"})
    _merge_form_extra(
        session, installment, scope=form_extra_scope, values=form_extra,
        context=context,
    )
    if refund_amount > 0:
        create_cashflow(
            session, pool_id=refund_pool_id, occurred_on=cancelled_on,
            direction="OUT", accounting_attribute="REFUND", category="REFUND",
            amount=refund_amount, order_id=order.id,
            source_type=CashflowSourceType.INSTALLMENT.value, source_id=installment.inst_no,
            note=f"分期取消退款：{text_reason}", actor=actor, user=user,
            operator_user_ids=operator_user_ids,
        )
    action = "CANCEL_SELL" if order.account_id is not None and order.order_type in IN_STOCK_ORDER_TYPES and order.status == "INSTALLMENT" else "CANCEL"
    order.status = transition(ORDER_TRANSITIONS, order.status, action, entity="订单")
    installment.status = transition(
        INSTALLMENT_TRANSITIONS, installment.status, "CANCEL", entity="分期合约"
    )
    account_status = apply_installment_cancellation_account_effect(
        session,
        order,
        actor=actor,
    )
    installment.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_CANCEL,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={
            "status": installment.status,
            "order_status": order.status,
            "account_status": account_status,
            "refund_amount": str(refund_amount),
        },
        reason=text_reason,
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="CANCEL",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return {
        "installment": installment,
        "order_status": order.status,
        "account_status": account_status,
        "refund_amount": refund_amount,
    }
