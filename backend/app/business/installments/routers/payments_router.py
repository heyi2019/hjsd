"""installments.router：分期合约、收款、交付与逾期标记（HS-01-06）。"""
from __future__ import annotations


from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.business.installments._shared import get_installment
from app.business.installments.queries import last_payment_pools
from app.core.errors import Conflict, NotFound
from app.core.database import get_db
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_ORDER_UPDATE,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.business.installments.operation_schema import CancelIn, DefaultIn, EarlySettlementIn, PaymentIn, PendingPaymentLinkIn, PendingCancellationCompleteIn
from app.business.installments.output_schema import InstallmentCancelResult, InstallmentOut, PaymentResult
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.pending import should_defer_payment, create_pending_payment, link_pending_payment, cancel_pending_payment, should_defer_settlement, create_pending_settlement
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments.pending_cancellation import needs_pending_cancellation, create_pending_cancellation, get_pending_cancellation
from app.business.installments.repayments import settlement as inst_settlement
from app.core.actor import actor_name as _actor
from app.domain.enums import AuditAction, CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit


router = APIRouter(tags=["HS-01 分期合约"])

post_payment = require_permissions(
    PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST, require_all=False
)
default_manage = require_permissions(PERM_ORDER_UPDATE)

from ._router_shared import _installment_output, _schedule_output

@router.post(
    "/installments/{installment_id}/payments", response_model=PaymentResult
)
def pay_installment(
    installment_id: int,
    payload: PaymentIn,
    db: Session = Depends(get_db),
    user: CurrentUser = post_payment,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> PaymentResult:
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"installments/{installment_id}/payments", key=idempotency_key, payload=payload)
    if replay is not None:
        pool_id = replay["installment"]["last_payment_pool_id"]
        if not replay.get("pending_payment_id") and not user.can_see_pool(pool_id):
            raise NotFound("收款账户不存在")
        return PaymentResult.model_validate(replay)
    if should_defer_payment(db, payload):
        installment, schedule, pending = create_pending_payment(db, installment_id, payload, actor=_actor(user), user=user)
        result = PaymentResult(installment=_installment_output(db, installment),
                               schedule=_schedule_output(schedule, installment.status), pending_payment_id=pending.id)
        complete_idempotency(record, result)
        return result
    installment, schedule = inst_pay(
        db,
        installment_id,
        amount=payload.amount,
        paid_on=payload.paid_on,
        period_no=payload.period_no,
        actor=_actor(user),
        pool_id=payload.pool_id,
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    result = PaymentResult(
        installment=_installment_output(db, installment),
        schedule=_schedule_output(schedule, installment.status),
    )
    result.installment.last_payment_pool_id = last_payment_pools(db, [installment.inst_no])[installment.inst_no]
    complete_idempotency(record, result)
    return result


@router.post("/installments/{installment_id}/payments/pending/{pending_id}/link", response_model=PaymentResult)
def link_installment_payment(installment_id: int, pending_id: int, payload: PendingPaymentLinkIn,
                             db: Session = Depends(get_db), user: CurrentUser = post_payment) -> PaymentResult:
    installment, schedule = link_pending_payment(db, installment_id, pending_id, payload.pool_id, actor=_actor(user), user=user, form_extra=payload.form_extra)
    return PaymentResult(installment=_installment_output(db, installment), schedule=_schedule_output(schedule, installment.status) if schedule else None)


@router.delete("/installments/{installment_id}/payments/pending/{pending_id}", status_code=204, response_model=None)
def cancel_installment_pending_payment(installment_id: int, pending_id: int,
                                       db: Session = Depends(get_db), user: CurrentUser = post_payment) -> None:
    cancel_pending_payment(db, installment_id, pending_id, actor=_actor(user), user=user)

def _cancel_installment(
    installment_id: int,
    payload: CancelIn,
    db: Session,
    user: CurrentUser,
    form_scope: str,
    idempotency_key: str,
    action: str,
) -> InstallmentCancelResult:
    installment = get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/{action}",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        pool_ids = db.scalars(select(Cashflow.pool_id).where(
            Cashflow.order_id == installment.order_id,
            Cashflow.source_type == CashflowSourceType.INSTALLMENT.value,
            Cashflow.source_id == installment.inst_no,
            Cashflow.category == "REFUND",
        )).all()
        if any(not user.can_see_pool(pool_id) for pool_id in pool_ids):
            raise NotFound("退款账户不存在")
        return InstallmentCancelResult.model_validate(replay)
    if needs_pending_cancellation(db, form_scope, payload):
        pending = create_pending_cancellation(db, installment_id, form_scope, payload, actor=_actor(user), user=user)
        order = db.get(Order, installment.order_id)
        if order is None:
            raise NotFound("分期合约所属订单不存在")
        output = InstallmentCancelResult(installment=_installment_output(db, installment), order_status=order.status,
            account_status=None, refund_amount=payload.refund_amount, pending_cancellation_id=pending.id)
        complete_idempotency(record, output)
        return output
    result = inst_cancel(
        db,
        installment_id,
        cancelled_on=payload.cancelled_on,
        actor=_actor(user),
        reason=payload.reason,
        refund_amount=payload.refund_amount,
        refund_pool_id=payload.refund_pool_id,
        form_extra=payload.form_extra,
        form_extra_scope=form_scope,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    output = InstallmentCancelResult(
        installment=_installment_output(db, result["installment"]),
        order_status=result["order_status"],
        account_status=result["account_status"],
        refund_amount=result["refund_amount"],
    )
    complete_idempotency(record, output)
    return output


@router.post("/installments/{installment_id}/cancellations/pending/{pending_id}/complete", response_model=InstallmentCancelResult)
def complete_pending_cancellation(installment_id: int, pending_id: int, payload: PendingCancellationCompleteIn,
                                  db: Session = Depends(get_db), user: CurrentUser = post_payment) -> InstallmentCancelResult:
    pending = get_pending_cancellation(db, installment_id, pending_id, user)
    if pending.completed_result is not None:
        if pending.refund_amount != payload.refund_amount or pending.refund_pool_id != payload.refund_pool_id:
            raise Conflict("取消申请已处理，退款资料不能再次修改")
        if payload.form_extra and any((pending.form_extra or {}).get(key) != value for key, value in payload.form_extra.items()):
            raise Conflict("取消申请已处理，补充字段不能再次修改")
        if pending.refund_pool_id is not None and not user.can_see_pool(pending.refund_pool_id):
            raise NotFound("退款账户不存在")
        return InstallmentCancelResult.model_validate(pending.completed_result)
    if payload.refund_amount > 0 and payload.refund_pool_id is None:
        raise Conflict("请选择退款账户后完成取消")
    extras = {**(pending.form_extra or {}), **(payload.form_extra or {})}
    completion = CancelIn(cancelled_on=pending.cancelled_on, reason=pending.reason, refund_amount=payload.refund_amount,
        refund_pool_id=payload.refund_pool_id, form_extra=extras, operator_user_ids=pending.operator_user_ids)
    if needs_pending_cancellation(db, pending.scope, completion):
        raise Conflict("请补齐退款资料后完成取消")
    result = inst_cancel(db, installment_id, cancelled_on=pending.cancelled_on, actor=_actor(user), reason=pending.reason,
        refund_amount=payload.refund_amount, refund_pool_id=payload.refund_pool_id, form_extra=extras,
        form_extra_scope=pending.scope, operator_user_ids=pending.operator_user_ids, user=user, pending_cancellation_id=pending.id)
    pending.refund_amount = payload.refund_amount
    pending.refund_pool_id = payload.refund_pool_id
    pending.form_extra = extras or None
    pending.updated_by = _actor(user)
    pending.completed_result = {}
    db.flush()
    output = InstallmentCancelResult(installment=_installment_output(db, result["installment"]), order_status=result["order_status"],
        account_status=result["account_status"], refund_amount=result["refund_amount"])
    pending.completed_result = output.model_dump(mode="json")
    db.flush()
    return output


@router.delete("/installments/{installment_id}/cancellations/pending/{pending_id}", status_code=204, response_model=None)
def discard_pending_cancellation(installment_id: int, pending_id: int, db: Session = Depends(get_db), user: CurrentUser = post_payment) -> None:
    pending = get_pending_cancellation(db, installment_id, pending_id, user)
    if pending.completed_result is not None:
        raise Conflict("取消申请已处理")
    pending.cancelled = True
    pending.updated_by = _actor(user)
    db.flush()
    installment = get_installment(db, installment_id, user)
    record_audit(db, action=AuditAction.INSTALLMENT_CANCEL_PENDING_DISCARD, entity_type="installment", entity_id=installment.inst_no,
                 actor=_actor(user), after={"pending_cancellation_id": pending.id})


@router.post("/installments/{installment_id}/cancel", response_model=InstallmentCancelResult)
def cancel_installment(
    installment_id: int, payload: CancelIn,
    db: Session = Depends(get_db), user: CurrentUser = post_payment,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentCancelResult:
    return _cancel_installment(installment_id, payload, db, user, "INSTCANCEL", idempotency_key, "cancel")


@router.post("/installments/{installment_id}/order-cancel", response_model=InstallmentCancelResult)
def cancel_installment_from_order(
    installment_id: int, payload: CancelIn,
    db: Session = Depends(get_db), user: CurrentUser = post_payment,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentCancelResult:
    return _cancel_installment(installment_id, payload, db, user, "INVCANCEL", idempotency_key, "order-cancel")

@router.post(
    "/installments/{installment_id}/settle-early", response_model=InstallmentOut
)
def settle_early_installment(
    installment_id: int,
    payload: EarlySettlementIn,
    db: Session = Depends(get_db),
    user: CurrentUser = post_payment,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentOut:
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/settle-early",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        if not replay.get("settlement_pending_id") and not user.can_see_pool(replay["last_payment_pool_id"]):
            raise NotFound("收款账户不存在")
        return InstallmentOut.model_validate(replay)
    if should_defer_settlement(db, payload):
        item, pending = create_pending_settlement(db, installment_id, payload, actor=_actor(user), user=user)
        output = _installment_output(db, item)
        output.settlement_pending_id = pending.id
        complete_idempotency(record, output)
        return output
    item = inst_settlement.settle_early(
        db,
        installment_id,
        paid_on=payload.paid_on,
        pool_id=payload.pool_id,
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        actor=_actor(user),
        user=user,
    )
    output = _installment_output(db, item)
    output.last_payment_pool_id = last_payment_pools(db, [item.inst_no])[item.inst_no]
    complete_idempotency(record, output)
    return output

@router.post(
    "/installments/{installment_id}/default", response_model=InstallmentOut
)
def default_installment(
    installment_id: int,
    payload: DefaultIn,
    db: Session = Depends(get_db),
    user: CurrentUser = default_manage,
) -> InstallmentOut:
    item = inst_settlement.mark_default(
        db,
        installment_id,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    return _installment_output(db, item)

__all__ = ["router"]
