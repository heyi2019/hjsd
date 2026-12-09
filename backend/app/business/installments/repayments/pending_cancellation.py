"""退款资料未齐时保存取消申请，补齐后重新校验并执行。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.installments._shared import configured_reason, get_installment, validate_refund_pool
from app.business.installments.operation_schema import CancelIn
from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, InstallmentStatus
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.installment import PendingInstallmentCancellation, PendingInstallmentPayment
from app.shared.audit import record_audit
from app.shared.form_field_rules import validate_form_extra
from app.shared.form_field_value import field_is_required
from app.shared.operation_operators import validate_optional_operator_ids


def needs_pending_cancellation(session: Session, scope: str, payload: CancelIn) -> bool:
    context = {**(payload.form_extra or {}), **payload.model_dump(exclude={"form_extra"})}
    fields = {field.field_key: field for field in session.scalars(select(OrderFormField).where(
        OrderFormField.order_type_code == scope, OrderFormField.field_key.in_(("refund_amount", "refund_pool_id")),
    ))}
    missing_amount = payload.refund_amount is None
    pool_field = fields.get("refund_pool_id")
    configured_pool_required = pool_field is not None and pool_field.is_active and field_is_required(pool_field, context)
    missing_pool = payload.refund_pool_id is None and (configured_pool_required or (payload.refund_amount is not None and payload.refund_amount > 0))
    for missing, key, label in ((missing_amount, "refund_amount", "实际退款金额"), (missing_pool, "refund_pool_id", "退款账户")):
        if not missing:
            continue
        field = fields.get(key)
        if field is None or (field.is_active and field_is_required(field, context)):
            raise Validation(f"请填写{label}" if key == "refund_amount" else f"请选择{label}", details={"field": key})
    return missing_amount or missing_pool


def create_pending_cancellation(session: Session, installment_id: int, scope: str, payload: CancelIn, *, actor: str, user: CurrentUser) -> PendingInstallmentCancellation:
    installment = get_installment(session, installment_id, user, for_update=True)
    if installment.status not in {InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value, InstallmentStatus.OVERDUE.value}:
        raise Conflict("当前合约状态不能取消")
    if session.scalar(select(PendingInstallmentCancellation.id).where(PendingInstallmentCancellation.installment_id == installment_id, PendingInstallmentCancellation.completed_result.is_(None), PendingInstallmentCancellation.cancelled.is_(False))):
        raise Conflict("请先处理已有的待补退款资料")
    if session.scalar(select(PendingInstallmentPayment.id).where(PendingInstallmentPayment.installment_id == installment_id, PendingInstallmentPayment.pool_id.is_(None), PendingInstallmentPayment.cancelled.is_(False))):
        raise Conflict("请先关联或取消待关联收款，再终止分期")
    context = {**(payload.form_extra or {}), **payload.model_dump(exclude={"form_extra"})}
    configured_reason(session, scope, payload.reason, context, "取消分期必须填写原因")
    validate_form_extra(session, order_type_code=scope, values=payload.form_extra, context=context)
    if payload.refund_amount is not None and payload.refund_amount > installment.paid_amount:
        raise Validation("退款金额不能超过已收款金额")
    validate_refund_pool(session, payload.refund_pool_id, user)
    operators = validate_optional_operator_ids(session, payload.operator_user_ids if payload.operator_user_ids is not None else [user.id])
    pending = PendingInstallmentCancellation(installment_id=installment_id, scope=scope, cancelled_on=payload.cancelled_on,
        reason=payload.reason, refund_amount=payload.refund_amount, refund_pool_id=payload.refund_pool_id,
        form_extra=payload.form_extra, operator_user_ids=operators, created_by=actor, updated_by=actor)
    session.add(pending)
    session.flush()
    record_audit(session, action=AuditAction.INSTALLMENT_CANCEL_PENDING, entity_type="installment", entity_id=installment.inst_no,
                 actor=actor, after={"pending_cancellation_id": pending.id, "scope": scope})
    return pending


def get_pending_cancellation(session: Session, installment_id: int, pending_id: int, user: CurrentUser) -> PendingInstallmentCancellation:
    get_installment(session, installment_id, user, for_update=True)
    pending = session.scalar(select(PendingInstallmentCancellation).where(PendingInstallmentCancellation.id == pending_id,
        PendingInstallmentCancellation.installment_id == installment_id).with_for_update())
    if pending is None:
        raise NotFound("待补退款资料不存在")
    if pending.cancelled:
        raise Conflict("待补退款资料已取消")
    return pending
