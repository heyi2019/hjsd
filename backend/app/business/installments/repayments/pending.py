"""缺少收款账户时保存和补录分期收款，不提前计入资金。"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.installments._shared import get_installment
from app.business.installments.repayments.pay import _pick_schedule, pay
from app.business.installments.repayments.settlement import settle_early
from app.business.installments.operation_schema import EarlySettlementIn, PaymentIn
from app.core.errors import Conflict, NotFound, Validation
from app.core.input_validation import positive_amount
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, InstallmentStatus
from app.domain.trade_models.form_config import OrderFormField
from app.domain.trade_models.installment import Installment, InstallmentSchedule, PendingInstallmentPayment
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import validate_form_extra
from app.shared.forms.form_field_value import field_is_required
from app.shared.orders.installment_amounts import remaining_receivable
from app.shared.operation_operators import validate_optional_operator_ids


def should_defer_payment(session: Session, payload: PaymentIn) -> bool:
    return _should_defer(session, "INSTPAY", payload)


def should_defer_settlement(session: Session, payload: EarlySettlementIn) -> bool:
    return _should_defer(session, "INSTSETTLE", payload)


def _should_defer(session: Session, scope: str, payload: PaymentIn | EarlySettlementIn) -> bool:
    if payload.pool_id is not None:
        return False
    field = session.scalar(select(OrderFormField).where(OrderFormField.order_type_code == scope, OrderFormField.field_key == "pool_id"))
    if field is None:
        return False  # 旧接口未配置时保持既有账户回退规则
    context = {**(payload.form_extra or {}), **payload.model_dump(exclude={"form_extra"})}
    if field.is_active and field_is_required(field, context):
        raise Validation("请选择本次收款账户", details={"field": "pool_id"})
    return True


def create_pending_settlement(session: Session, installment_id: int, payload: EarlySettlementIn, *, actor: str, user: CurrentUser) -> tuple[Installment, PendingInstallmentPayment]:
    installment = get_installment(session, installment_id, user, for_update=True)
    if installment.status in (InstallmentStatus.CANCELLED.value, InstallmentStatus.DELIVERED.value, InstallmentStatus.SETTLED.value, InstallmentStatus.DEFAULTED.value, InstallmentStatus.CLOSED.value):
        raise Conflict("当前合约状态不可提前结清")
    existing = session.scalar(select(PendingInstallmentPayment.id).where(PendingInstallmentPayment.installment_id == installment.id, PendingInstallmentPayment.pool_id.is_(None), PendingInstallmentPayment.cancelled.is_(False)))
    if existing is not None:
        raise Conflict("请先处理待关联收款")
    amount = remaining_receivable(installment)
    if amount <= 0:
        raise Validation("合约没有剩余应收，不能重复提前结清")
    validate_form_extra(session, order_type_code="INSTSETTLE", values=payload.form_extra, context={**payload.model_dump(exclude={"form_extra"}), "pool_id": None})
    operators = validate_optional_operator_ids(session, payload.operator_user_ids if payload.operator_user_ids is not None else [user.id])
    pending = PendingInstallmentPayment(installment_id=installment.id, schedule_id=None, scope="INSTSETTLE", amount=amount, paid_on=payload.paid_on, note=payload.note, form_extra=payload.form_extra, operator_user_ids=operators, created_by=actor, updated_by=actor)
    session.add(pending)
    session.flush()
    record_audit(session, action=AuditAction.INSTALLMENT_PAYMENT_PENDING, entity_type="installment", entity_id=installment.inst_no, actor=actor, after={"pending_payment_id": pending.id, "scope": "INSTSETTLE", "amount": str(amount)})
    return installment, pending


def create_pending_payment(session: Session, installment_id: int, payload: PaymentIn, *, actor: str, user: CurrentUser) -> tuple[Installment, InstallmentSchedule, PendingInstallmentPayment]:
    installment = get_installment(session, installment_id, user, for_update=True)
    if installment.status in (InstallmentStatus.CANCELLED.value, InstallmentStatus.DELIVERED.value, InstallmentStatus.CLOSED.value):
        raise Conflict("当前合约状态不可登记收款")
    amount = positive_amount(payload.amount, field="amount")
    pending_total = to_money(session.scalar(select(func.coalesce(func.sum(PendingInstallmentPayment.amount), 0)).where(
        PendingInstallmentPayment.installment_id == installment.id, PendingInstallmentPayment.pool_id.is_(None), PendingInstallmentPayment.cancelled.is_(False),
    )))
    if amount + pending_total > remaining_receivable(installment):
        raise Validation("收款金额超过剩余应收")
    schedule = _pick_schedule(session, installment, payload.period_no)
    outstanding = to_money(schedule.due_amount) - to_money(schedule.received_amount) - to_money(schedule.waived_amount)
    pending_period = to_money(session.scalar(select(func.coalesce(func.sum(PendingInstallmentPayment.amount), 0)).where(
        PendingInstallmentPayment.schedule_id == schedule.id, PendingInstallmentPayment.pool_id.is_(None), PendingInstallmentPayment.cancelled.is_(False),
    )))
    if amount + pending_period > outstanding:
        raise Validation("收款金额超过期次剩余应收")
    validate_form_extra(session, order_type_code="INSTPAY", values=payload.form_extra,
                        context={**payload.model_dump(exclude={"form_extra"}), "pool_id": None})
    operators = validate_optional_operator_ids(session, payload.operator_user_ids if payload.operator_user_ids is not None else [user.id])
    pending = PendingInstallmentPayment(installment_id=installment.id, schedule_id=schedule.id, amount=amount,
        paid_on=payload.paid_on, note=payload.note, form_extra=payload.form_extra,
        operator_user_ids=operators, created_by=actor, updated_by=actor)
    session.add(pending)
    session.flush()
    record_audit(session, action=AuditAction.INSTALLMENT_PAYMENT_PENDING, entity_type="installment", entity_id=installment.inst_no,
                 actor=actor, after={"pending_payment_id": pending.id, "amount": str(amount), "period_no": schedule.period_no})
    return installment, schedule, pending


def link_pending_payment(session: Session, installment_id: int, pending_id: int, pool_id: int, *, actor: str, user: CurrentUser, form_extra: dict | None = None) -> tuple[Installment, InstallmentSchedule | None]:
    installment = get_installment(session, installment_id, user, for_update=True)
    pending = session.scalar(select(PendingInstallmentPayment).where(
        PendingInstallmentPayment.id == pending_id, PendingInstallmentPayment.installment_id == installment_id,
    ).with_for_update())
    if pending is None:
        raise NotFound("待关联收款不存在")
    if pending.cancelled:
        raise Conflict("待关联收款已取消")
    schedule = session.get(InstallmentSchedule, pending.schedule_id) if pending.schedule_id is not None else None
    if schedule is None and pending.scope != "INSTSETTLE":
        raise NotFound("收款期次不存在")
    if pending.pool_id is not None:
        if pending.pool_id != pool_id:
            raise Conflict("收款已关联其他账户，请刷新后核对")
        if form_extra and any((pending.form_extra or {}).get(key) != value for key, value in form_extra.items()):
            raise Conflict("收款已入账，补充字段不能再次修改")
        if not user.can_see_pool(pool_id):
            raise NotFound("收款账户不存在")
        return installment, schedule
    merged_extra = {**(pending.form_extra or {}), **(form_extra or {})}
    if pending.scope == "INSTSETTLE":
        installment = settle_early(session, installment_id, paid_on=pending.paid_on, actor=actor, pool_id=pool_id,
            note=pending.note, form_extra=merged_extra, operator_user_ids=pending.operator_user_ids, user=user, pending_payment_id=pending.id)
    else:
        assert schedule is not None
        installment, schedule = pay(session, installment_id, amount=pending.amount, paid_on=pending.paid_on,
            period_no=schedule.period_no, actor=actor, pool_id=pool_id, note=pending.note, form_extra=merged_extra,
            operator_user_ids=pending.operator_user_ids, user=user, pending_payment_id=pending.id)
    pending.pool_id = pool_id
    pending.form_extra = merged_extra or None
    pending.updated_by = actor
    session.flush()
    record_audit(session, action=AuditAction.INSTALLMENT_PAYMENT_LINK, entity_type="installment", entity_id=installment.inst_no,
                 actor=actor, after={"pending_payment_id": pending.id, "pool_id": pool_id})
    return installment, schedule


def cancel_pending_payment(session: Session, installment_id: int, pending_id: int, *, actor: str, user: CurrentUser) -> None:
    installment = get_installment(session, installment_id, user, for_update=True)
    pending = session.scalar(select(PendingInstallmentPayment).where(
        PendingInstallmentPayment.id == pending_id, PendingInstallmentPayment.installment_id == installment_id,
    ).with_for_update())
    if pending is None:
        raise NotFound("待关联收款不存在")
    if pending.pool_id is not None:
        raise Conflict("收款已入账，不能取消待关联记录")
    if pending.cancelled:
        return
    pending.cancelled = True
    pending.updated_by = actor
    session.flush()
    record_audit(session, action=AuditAction.INSTALLMENT_PAYMENT_PENDING_CANCEL, entity_type="installment", entity_id=installment.inst_no,
                 actor=actor, after={"pending_payment_id": pending.id})
