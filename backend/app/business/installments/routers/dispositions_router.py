"""installments.router：分期违约、回收与交付（HS-01-06）。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import (
    PERM_INSTALLMENT_DEFAULT,
    PERM_INSTALLMENT_READ,
    PERM_INSTALLMENT_RECOVER,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.business.installments.schemas.operations import DefaultIn, DeliverIn, RecoverIn
from ..dispositions.default import mark_default
from app.business.installments.schemas.outputs import DispositionOut, InstallmentOut
from app.business.installments.dispositions import delivery as inst_delivery, recovery as inst_recovery
from app.core.actor import actor_name as _actor
from app.shared.idempotency import complete_idempotency

from ._access import read_access
from .replay import reserve_installment_action, visible_replay
from .responses import installment_output


router = APIRouter(tags=["HS-01 分期合约"])

post_delivery = require_permissions(PERM_ORDER_EVENT_POST, PERM_INSTALLMENT_READ)


@router.post(
    "/installments/{installment_id}/recover",
    response_model=DispositionOut,
)
def recover_installment_account(
    installment_id: int,
    payload: RecoverIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_RECOVER),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> DispositionOut:
    _, record, replay = reserve_installment_action(
        db, installment_id, user, "recover", idempotency_key, payload,
    )
    if replay is not None:
        return DispositionOut.model_validate(replay)
    item = inst_recovery.recover_account(
        db,
        installment_id,
        expected_revision=payload.expected_revision,
        occurred_on=payload.occurred_on,
        recovery_cost=payload.recovery_cost,
        actor=_actor(user),
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    output = DispositionOut.model_validate(item)
    complete_idempotency(record, output)
    return output

@router.get(
    "/installments/{installment_id}/dispositions",
    response_model=list[DispositionOut],
)
def list_installment_dispositions(
    installment_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> list[DispositionOut]:
    return [
        DispositionOut.model_validate(item)
        for item in inst_recovery.list_dispositions(db, installment_id, user)
    ]

@router.post(
    "/installments/{installment_id}/deliver", response_model=InstallmentOut
)
def deliver_installment(
    installment_id: int,
    payload: DeliverIn,
    db: Session = Depends(get_db),
    user: CurrentUser = post_delivery,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentOut:
    _, record, replay = reserve_installment_action(
        db, installment_id, user, "deliver", idempotency_key, payload,
    )
    if replay is not None:
        return visible_replay(db, InstallmentOut.model_validate(replay), user)
    item = inst_delivery.deliver(
        db,
        installment_id,
        expected_revision=payload.expected_revision,
        delivered_on=payload.delivered_on,
        note=payload.note,
        proof_files=payload.proof_files,
        bound_phone=payload.bound_phone,
        bound_phone_owner=payload.bound_phone_owner,
        form_extra=payload.form_extra,
        actor=_actor(user),
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    output = installment_output(db, item, user)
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
    item = mark_default(
        db,
        installment_id,
        expected_revision=payload.expected_revision,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    return installment_output(db, item, user)
