"""分期终止、订单取消及确认。"""
from __future__ import annotations
from typing import Annotated
from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.shared.idempotency import confirmed_response, complete_idempotency
from app.business.installments.queries.contract_access import get_installment
from app.core.errors import NotFound, PermissionDenied
from app.core.database import get_db
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_INSTALLMENT_CANCEL,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import require_permissions
from app.business.installments.schemas.operations import CancelIn
from app.business.installments.schemas.outputs import InstallmentCancelResult
from app.business.installments.dispositions.cancel import cancel_installment as inst_cancel
from app.core.actor import actor_name as _actor
from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from .replay import reserve_installment_action, visible_replay
from .responses import installment_output


router = APIRouter(tags=["HS-01 分期合约"])


post_payment = require_permissions(
    PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST, require_all=False
)


def _require_cancel_permission(user: CurrentUser) -> None:
    if not user.has(PERM_INSTALLMENT_CANCEL):
        raise PermissionDenied("当前角色无权终止分期及退款")


def _cancel_installment(
    installment_id: int,
    payload: CancelIn,
    db: Session,
    user: CurrentUser,
    form_scope: str,
    idempotency_key: str,
    action: str,
) -> InstallmentCancelResult:
    _require_cancel_permission(user)
    installment, record, replay = reserve_installment_action(
        db, installment_id, user, action, idempotency_key, payload,
    )
    if replay is not None:
        return _visible_cancel_installment(db, installment, user, replay)
    result = inst_cancel(
        db,
        installment_id,
        expected_revision=payload.expected_revision,
        cancelled_on=payload.cancelled_on,
        actor=_actor(user),
        reason=payload.reason,
        refund_amount=payload.refund_amount,
        proof_images=payload.proof_images,
        refund_pool_id=payload.refund_pool_id,
        form_extra=payload.form_extra,
        form_extra_scope=form_scope,
        from_order=action == "order-cancel",
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    output = InstallmentCancelResult(
        installment=installment_output(db, result["installment"], user),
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


def _visible_cancel_installment(db: Session, installment: Installment, user: CurrentUser, replay: dict) -> InstallmentCancelResult:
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


def _confirm_cancel(
    installment_id: int, payload: CancelIn, db: Session, user: CurrentUser, idempotency_key: str, action: str,
) -> InstallmentCancelResult | None:
    _require_cancel_permission(user)
    installment = get_installment(db, installment_id, user)
    replay = confirmed_response(
        db, user_id=user.id, scope=f"installments/{installment_id}/{action}",
        key=idempotency_key, payload=payload,
    )
    return _visible_cancel_installment(db, installment, user, replay) if replay else None


@router.post("/installments/{installment_id}/cancel/confirmation", response_model=InstallmentCancelResult | None)
def confirm_cancel(
    installment_id: int, payload: CancelIn, db: Session = Depends(get_db),
    user: CurrentUser = post_payment, *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentCancelResult | None:
    return _confirm_cancel(installment_id, payload, db, user, idempotency_key, "cancel")


@router.post("/installments/{installment_id}/order-cancel/confirmation", response_model=InstallmentCancelResult | None)
def confirm_order_cancel(
    installment_id: int, payload: CancelIn, db: Session = Depends(get_db),
    user: CurrentUser = post_payment, *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentCancelResult | None:
    return _confirm_cancel(installment_id, payload, db, user, idempotency_key, "order-cancel")
