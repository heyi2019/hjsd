"""分期终止、实际退款与库存状态恢复。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any
from app.shared.forms.payment_proof import validate_payment_proof
from app.shared.audit import record_audit
from app.shared.orders.installment_customers import installment_customer_snapshot
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType
from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.business.collaboration import create_cashflow
from app.business.shared.recovered_sale import reconcile_resale
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.time import now_second
from app.shared.operation_operators import upsert_operation_operators
from app.core.state_machine import INSTALLMENT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.business.shared.cancellation.cancellation_model import apply_installment_cancellation_account_effect
from app.business.shared.cancellation.installment_cancellation import (
    CANCELLABLE_INSTALLMENT_STATUSES, CANCELLABLE_ORDER_STATUSES,
)
from app.domain.enums import AuditAction
from app.domain.foundation import Pool
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_value import field_is_required
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import Cashflow
from app.business.shared.installment_payments import valid_payment_condition
from app.business.shared.installment_dates import validate_closure_date
from ..write_lock import lock_installment_for_write
from .._shared import _merge_form_extra, configured_reason


def validate_refund_pool(session: Session, pool_id: int | None, user: CurrentUser | None,
                         scope: str, context: Mapping[str, Any]) -> None:
    if pool_id is None:
        field = session.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == scope, OrderFormField.field_key == "refund_pool_id",
        ))
        if context["refund_amount"] > 0 or (field and field.is_active and field_is_required(field, context)):
            raise Validation("请选择退款账户", details={"field": "refund_pool_id"})
        return
    pool = session.get(Pool, pool_id)
    if pool is None or pool.status != "ACTIVE" or (user is not None and not user.can_see_pool(pool_id)):
        raise NotFound("退款账户不存在")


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
    proof_images: list[str] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
    from_order: bool = False,
) -> dict[str, Any]:
    """终止交付前分期并登记已收款的实际退款。"""
    installment, _ = lock_installment_for_write(
        session, installment_id, user, expected_revision=expected_revision,
        reopen_actor=actor, from_order=from_order,
    )
    context = {**(form_extra or {}), "cancelled_on": cancelled_on, "reason": reason, "refund_amount": refund_amount, "refund_pool_id": refund_pool_id, "operator_user_ids": operator_user_ids}
    text_reason = configured_reason(session, form_extra_scope, reason, context, "取消分期必须填写原因")
    validate_refund_pool(session, refund_pool_id, user, form_extra_scope, context)
    if installment.status not in CANCELLABLE_INSTALLMENT_STATUSES:
        raise Conflict(
            f"合约 {installment.inst_no} 状态 {installment.status}，不能取消",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"inst_no": installment.inst_no, "status": installment.status},
        )

    order = session.get(Order, installment.order_id)
    if order is None:
        raise NotFound("分期合约所属订单不存在", details={"order_id": installment.order_id})
    if cancelled_on > now_second().date():
        raise Validation("终止日期不能晚于今天", details={"field": "cancelled_on"})
    validate_closure_date(session, installment, cancelled_on, "cancelled_on", "终止日期")
    if order.status not in CANCELLABLE_ORDER_STATUSES:
        raise Conflict(
            f"订单 {order.order_no} 当前状态 {order.status}，不能取消分期",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"order_no": order.order_no, "status": order.status},
        )
    direct_cashflows = session.scalars(select(Cashflow).where(
        valid_payment_condition(), Cashflow.order_id == order.id, Cashflow.source_id == installment.inst_no,
    )).all()
    paid = sum((to_money(flow.amount) for flow in direct_cashflows), Decimal("0"))
    if paid != to_money(installment.paid_amount):
        raise Validation("分期收款记录与资金流水不一致，请先核对后再取消", details={"installment_id": installment.id})
    if any(flow.occurred_on > cancelled_on for flow in direct_cashflows):
        raise Validation("终止日期不能早于已登记的收款日期")
    refund_amount = to_money(refund_amount)
    if refund_amount < 0 or refund_amount > paid:
        raise Validation("退款金额不能超过已收款金额", details={"paid_amount": str(paid)})
    checked = _merge_form_extra(
        session, installment, scope=form_extra_scope, values=form_extra,
        context=context,
    )
    if proof_images and refund_amount == 0:
        raise Validation("零元退款没有可关联凭证的流水")
    flow = None
    if refund_amount > 0:
        validate_payment_proof(session, form_extra_scope, proof_images)
        flow = create_cashflow(
            session, pool_id=refund_pool_id, occurred_on=cancelled_on,
            direction="OUT", accounting_attribute="REFUND", category="REFUND",
            amount=refund_amount, order_id=order.id,
            source_type=CashflowSourceType.INSTALLMENT.value, source_id=installment.inst_no,
            actor=actor, user=user, proof_images=proof_images, proof_scope=form_extra_scope,
            operator_user_ids=operator_user_ids,
        )
    action = "CANCEL_SELL" if order.account_id is not None and order.order_type in IN_STOCK_ORDER_TYPES and order.status == "INSTALLMENT" else "CANCEL"
    customers = installment_customer_snapshot(session, installment.id)
    order.status = transition(ORDER_TRANSITIONS, order.status, action, entity="订单")
    installment.status = transition(
        INSTALLMENT_TRANSITIONS, installment.status, "CANCEL", entity="分期合约"
    )
    account_status = apply_installment_cancellation_account_effect(
        session,
        order,
        actor=actor,
    )
    reconcile_resale(session, order, actor)
    installment.updated_by = actor
    session.flush()
    operation = upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="CANCEL",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=business_timestamp(cancelled_on, flow.created_at if flow else now_second()),
    )
    if flow is not None:
        flow.operator_user_ids = list(operation.operator_user_ids)
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_CANCEL,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={
            "operator_user_ids": list(operation.operator_user_ids), "occurred_on": cancelled_on.isoformat(),
            "order_no": order.order_no, "inst_no": installment.inst_no,
            **customers,
            "flow_no": flow.flow_no if flow else None, "pool_id": flow.pool_id if flow else None,
            "direction": flow.direction if flow else None,
            "status": installment.status,
            "order_status": order.status,
            "account_status": account_status,
            "refund_amount": str(refund_amount),
            "bound_phone": (order.form_extra or {}).get("sell_bound_phone"),
            "bound_phone_owner": (order.form_extra or {}).get("sell_bound_phone_owner"),
            **({"form_extra": checked, "form_extra_scope": form_extra_scope} if checked else {}),
        },
        reason=text_reason,
    )
    return {
        "installment": installment,
        "order_status": order.status,
        "account_status": account_status,
        "refund_amount": refund_amount,
    }
