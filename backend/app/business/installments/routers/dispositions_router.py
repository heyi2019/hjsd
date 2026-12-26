"""installments.router：分期合约、收款、交付与逾期标记（HS-01-06）。"""
from __future__ import annotations

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import (
    PERM_INSTALLMENT_RECOVER,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.business.installments.operation_schema import DeliverIn, RecoverIn
from app.business.installments.output_schema import DispositionOut, InstallmentOut, MarkOverdueOut
from app.business.installments import delivery as inst_delivery, overdue as inst_overdue, recovery as inst_recovery
from app.core.actor import actor_name as _actor
from app.business.installments._shared import get_installment
from app.shared.idempotency import complete_idempotency, reserve_idempotency


router = APIRouter(tags=["HS-01 分期合约"])

post_delivery = require_permissions(PERM_ORDER_EVENT_POST)

from ._access import read_access
from ._router_shared import check_installment_revision, visible_replay, _installment_output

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
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/recover",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        return DispositionOut.model_validate(replay)
    check_installment_revision(db, installment_id, user, payload.expected_revision)
    item = inst_recovery.recover_account(
        db,
        installment_id,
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
    get_installment(db, installment_id, user)
    record, replay = reserve_idempotency(
        db, user_id=user.id, scope=f"installments/{installment_id}/deliver",
        key=idempotency_key, payload=payload,
    )
    if replay is not None:
        return visible_replay(db, InstallmentOut.model_validate(replay), user)
    check_installment_revision(db, installment_id, user, payload.expected_revision, delivery=payload)
    item = inst_delivery.deliver(
        db,
        installment_id,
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
    output = _installment_output(db, item, user)
    complete_idempotency(record, output)
    return output

@router.post(
    "/installments/mark-overdue",
    response_model=MarkOverdueOut,
    status_code=200,
)
def mark_overdue(
    as_of: date = Query(default_factory=date.today),
    db: Session = Depends(get_db),
    user: CurrentUser = post_delivery,
) -> MarkOverdueOut:
    if as_of > date.today():
        raise Validation("标记逾期日期不能晚于今天", details={"field": "as_of"})
    return MarkOverdueOut(
        marked=inst_overdue.mark_overdue(db, as_of=as_of, actor=_actor(user), user=user)
    )

__all__ = ["router"]
