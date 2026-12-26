"""提前结清及追偿确认。"""
from __future__ import annotations
from typing import Annotated
from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session
from app.shared.idempotency import confirmed_response, complete_idempotency
from app.business.installments.queries.contract_access import get_installment
from app.core.errors import NotFound
from app.core.database import get_db
from app.core.security import PERM_INSTALLMENT_SETTLE, CurrentUser
from app.settings.auth.session import require_permissions
from app.business.installments.schemas.operations import EarlySettlementIn
from app.business.installments.schemas.outputs import InstallmentOut
from app.business.installments.repayments import settlement as inst_settlement
from app.core.actor import actor_name as _actor
from .replay import reserve_installment_action, visible_replay
from .responses import installment_output


router = APIRouter(tags=["HS-01 分期合约"])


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
    _, record, replay = reserve_installment_action(
        db, installment_id, user, "settle-early", idempotency_key, payload,
    )
    if replay is not None:
        return _visible_settle_early_installment(db, user, replay, payload)
    item = inst_settlement.settle_early(
        db,
        installment_id,
        expected_revision=payload.expected_revision,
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
    output = installment_output(db, item, user)
    complete_idempotency(record, output)
    return output


def _visible_settle_early_installment(
    db: Session, user: CurrentUser, replay: dict, payload: EarlySettlementIn,
) -> InstallmentOut:
    # 确认追偿没有新流水，历史收款由 visible_replay 按当前账户权限过滤。
    if payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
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
    return _visible_settle_early_installment(db, user, replay, payload) if replay else None
