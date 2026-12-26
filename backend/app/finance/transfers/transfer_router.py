"""资金划转确认、创建和修复。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import NotFound
from app.core.security import CurrentUser, PERM_TRANSFER_POST
from app.settings.auth.session import require_permissions
from app.shared.idempotency import complete_idempotency, confirmed_response, reserve_idempotency

from .transfer_create import create_transfer as finance_create_transfer
from .transfer_output import _transfer_out
from .transfer_repair import repair_transfer as finance_repair_transfer
from .transfer_schemas import TransferCreate, TransferOut, TransferRepair

router = APIRouter(tags=["资金对账与划转"])
post_transfer = require_permissions(PERM_TRANSFER_POST)


@router.post("/transfers/confirmation", response_model=TransferOut | None)
def confirm_transfer(
    payload: TransferCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_transfer,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> TransferOut | None:
    if not user.can_see_pool(payload.source_pool_id) or not user.can_see_pool(payload.target_pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.source_pool_id})
    saved = confirmed_response(db, user_id=user.id, scope="transfers", key=idempotency_key, payload=payload)
    return TransferOut.model_validate(saved) if saved is not None else None


@router.post("/transfers", response_model=TransferOut, status_code=201)
def create_transfer(
    payload: TransferCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_transfer,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> TransferOut:
    if not user.can_see_pool(payload.source_pool_id) or not user.can_see_pool(payload.target_pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.source_pool_id})
    record, replay = reserve_idempotency(db, user_id=user.id, scope="transfers", key=idempotency_key, payload=payload)
    if replay is not None:
        return TransferOut.model_validate(replay)
    result = finance_create_transfer(
        db,
        source_pool_id=payload.source_pool_id,
        target_pool_id=payload.target_pool_id,
        amount=payload.amount,
        occurred_on=payload.occurred_on,
        actor=_actor(user),
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
        proof_images=payload.proof_images,
    )
    response = _transfer_out(db, result)
    complete_idempotency(record, response)
    return response


@router.post(
    "/transfers/{transfer_id}/repair",
    response_model=TransferOut,
)
def repair_transfer(
    transfer_id: str,
    payload: TransferRepair,
    db: Session = Depends(get_db),
    user: CurrentUser = post_transfer,
) -> TransferOut:
    if not user.can_see_pool(payload.counterpart_pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.counterpart_pool_id})
    result = finance_repair_transfer(
        db,
        transfer_id,
        counterpart_pool_id=payload.counterpart_pool_id,
        included_in_count=payload.included_in_count,
        actor=_actor(user),
        reason=payload.reason,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    return _transfer_out(db, result)
