"""installments.router：分期合约、收款、交付与逾期标记（HS-01-06）。"""
from __future__ import annotations


from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.idempotency import confirmed_response, reserve_idempotency, complete_idempotency
from app.business.installments._shared import get_installment
from app.core.errors import NotFound, PermissionDenied
from app.core.write_revision import check_revision
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.shared.installment_revision import installment_revision
from app.core.database import get_db
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_INSTALLMENT_PAY,
    PERM_INSTALLMENT_SETTLE,
    PERM_INSTALLMENT_DEFAULT,
    PERM_INSTALLMENT_CANCEL,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.business.installments.operation_schema import CancelIn, DefaultIn, EarlySettlementIn, PaymentIn
from app.business.installments.output_schema import InstallmentCancelResult, InstallmentOut, PaymentResult
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.installments.repayments.cancel import cancel_installment as inst_cancel
from app.business.installments.repayments import settlement as inst_settlement
from app.core.actor import actor_name as _actor
from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow


router = APIRouter(tags=["HS-01 分期合约"])

post_payment = require_permissions(
    PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST, require_all=False
)

from ._router_shared import visible_replay, _installment_output, _schedule_output


def _check_receipt(db: Session, installment_id: int, user: CurrentUser, expected: str | None,
                   *, from_order: bool = False) -> None:
    if expected is None:
        return
    item = get_installment(db, installment_id, user, for_update=True)
    rows = [] if from_order else db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == installment_id,
    ).execution_options(populate_existing=True)).all()
    check_revision(expected, installment_revision(item, rows), "分期合约或收款计划")


@router.post(
    "/installments/{installment_id}/payments", response_model=PaymentResult
)
def pay_installment(
    installment_id: int,
    payload: PaymentIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_PAY),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> PaymentResult:
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"installments/{installment_id}/payments", key=idempotency_key, payload=payload)
    if replay is not None:
        return _visible_pay_installment(db, installment_id, user, replay)
    _check_receipt(db, installment_id, user, payload.expected_revision)
    installment, schedule = inst_pay(
        db,
        installment_id,
        amount=payload.amount,
        proof_images=payload.proof_images,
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
        installment=_installment_output(db, installment, user),
        schedule=_schedule_output(schedule, installment.status),
    )
    complete_idempotency(record, result)
    return result


def _cancel_installment(
    installment_id: int,
    payload: CancelIn,
    db: Session,
    user: CurrentUser,
    form_scope: str,
    idempotency_key: str,
    action: str,
) -> InstallmentCancelResult:
    if not user.has(PERM_INSTALLMENT_CANCEL):
        raise PermissionDenied("当前角色无权终止分期及退款")
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/{action}",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        return _visible_cancel_installment(db, installment_id, user, replay)
    _check_receipt(db, installment_id, user, payload.expected_revision, from_order=action == "order-cancel")
    result = inst_cancel(
        db,
        installment_id,
        cancelled_on=payload.cancelled_on,
        actor=_actor(user),
        reason=payload.reason,
        refund_amount=payload.refund_amount,
        proof_images=payload.proof_images,
        refund_pool_id=payload.refund_pool_id,
        form_extra=payload.form_extra,
        form_extra_scope=form_scope,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    output = InstallmentCancelResult(
        installment=_installment_output(db, result["installment"], user),
        order_status=result["order_status"],
        account_status=result["account_status"],
        refund_amount=result["refund_amount"],
    )
    complete_idempotency(record, output)
    return output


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
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_SETTLE),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentOut:
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/settle-early",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        return _visible_settle_early_installment(db, installment_id, user, replay)
    _check_receipt(db, installment_id, user, payload.expected_revision)
    item = inst_settlement.settle_early(
        db,
        installment_id,
        paid_on=payload.paid_on,
        pool_id=payload.pool_id,
        confirm_recovery=payload.confirm_recovery,
        proof_images=payload.proof_images,
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        actor=_actor(user),
        user=user,
    )
    output = _installment_output(db, item, user)
    complete_idempotency(record, output)
    return output

@router.post(
    "/installments/{installment_id}/default", response_model=InstallmentOut
)
def default_installment(
    installment_id: int,
    payload: DefaultIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_DEFAULT),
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
    return _installment_output(db, item, user)

__all__ = ["router"]


def _visible_pay_installment(db: Session, installment_id: int, user: CurrentUser, replay: dict) -> PaymentResult:
    pool_id = replay["installment"]["last_payment_pool_id"]
    if not user.can_see_pool(pool_id):
        raise NotFound("收款账户不存在")
    cached = PaymentResult.model_validate(replay)
    visible_replay(db, cached.installment, user)
    return cached


@router.post("/installments/{installment_id}/payments/confirmation", response_model=PaymentResult | None)
def confirm_payments(
    installment_id: int, payload: PaymentIn, db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_PAY), *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> PaymentResult | None:
    get_installment(db, installment_id, user)
    replay = confirmed_response(db, user_id=user.id, scope=f"installments/{installment_id}/payments",
                                key=idempotency_key, payload=payload)
    return _visible_pay_installment(db, installment_id, user, replay) if replay else None


def _visible_cancel_installment(db: Session, installment_id: int, user: CurrentUser, replay: dict) -> InstallmentCancelResult:
    installment = get_installment(db, installment_id, user)
    pool_ids = db.scalars(select(Cashflow.pool_id).where(
        Cashflow.order_id == installment.order_id,
        Cashflow.source_type == CashflowSourceType.INSTALLMENT.value,
        Cashflow.source_id == installment.inst_no,
        Cashflow.category == "REFUND",
    )).all()
    if any(not user.can_see_pool(pool_id) for pool_id in pool_ids):
        raise NotFound("退款账户不存在")
    cached = InstallmentCancelResult.model_validate(replay)
    visible_replay(db, cached.installment, user)
    return cached


@router.post("/installments/{installment_id}/cancel/confirmation", response_model=InstallmentCancelResult | None)
def confirm_cancel(
    installment_id: int, payload: CancelIn, db: Session = Depends(get_db),
    user: CurrentUser = post_payment, *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentCancelResult | None:
    if not user.has(PERM_INSTALLMENT_CANCEL):
        raise PermissionDenied("当前角色无权终止分期及退款")
    get_installment(db, installment_id, user)
    replay = confirmed_response(db, user_id=user.id, scope=f"installments/{installment_id}/cancel",
                                key=idempotency_key, payload=payload)
    return _visible_cancel_installment(db, installment_id, user, replay) if replay else None


@router.post("/installments/{installment_id}/order-cancel/confirmation", response_model=InstallmentCancelResult | None)
def confirm_order_cancel(
    installment_id: int, payload: CancelIn, db: Session = Depends(get_db),
    user: CurrentUser = post_payment, *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentCancelResult | None:
    if not user.has(PERM_INSTALLMENT_CANCEL):
        raise PermissionDenied("当前角色无权终止分期及退款")
    get_installment(db, installment_id, user)
    replay = confirmed_response(db, user_id=user.id, scope=f"installments/{installment_id}/order-cancel",
                                key=idempotency_key, payload=payload)
    return _visible_cancel_installment(db, installment_id, user, replay) if replay else None


def _visible_settle_early_installment(db: Session, installment_id: int, user: CurrentUser, replay: dict) -> InstallmentOut:
    if replay.get("last_payment_pool_id") is not None and not user.can_see_pool(replay["last_payment_pool_id"]):
        raise NotFound("收款账户不存在")
    return visible_replay(db, InstallmentOut.model_validate(replay), user)


@router.post("/installments/{installment_id}/settle-early/confirmation", response_model=InstallmentOut | None)
def confirm_settle_early(
    installment_id: int, payload: EarlySettlementIn, db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_SETTLE), *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentOut | None:
    get_installment(db, installment_id, user)
    replay = confirmed_response(db, user_id=user.id, scope=f"installments/{installment_id}/settle-early",
                                key=idempotency_key, payload=payload)
    return _visible_settle_early_installment(db, installment_id, user, replay) if replay else None
