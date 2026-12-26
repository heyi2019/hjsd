"""分期收款与确认。"""
from __future__ import annotations
from typing import Annotated
from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session
from app.shared.idempotency import confirmed_response, complete_idempotency
from app.business.installments.queries.contract_access import get_installment
from app.core.errors import NotFound
from app.core.database import get_db
from app.core.security import PERM_INSTALLMENT_PAY, CurrentUser
from app.settings.auth.session import require_permissions
from app.business.installments.schemas.operations import PaymentIn
from app.business.installments.schemas.outputs import PaymentResult
from app.business.installments.repayments.pay import pay as inst_pay
from app.core.actor import actor_name as _actor
from .replay import reserve_installment_action, visible_replay
from .responses import installment_output, schedule_output


router = APIRouter(tags=["HS-01 分期合约"])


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
    _, record, replay = reserve_installment_action(
        db, installment_id, user, "payments", idempotency_key, payload,
    )
    if replay is not None:
        return _visible_pay_installment(db, installment_id, user, replay)
    installment, schedule = inst_pay(
        db,
        installment_id,
        expected_revision=payload.expected_revision,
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
        installment=installment_output(db, installment, user),
        schedule=schedule_output(schedule, installment.status),
    )
    complete_idempotency(record, result)
    return result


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
