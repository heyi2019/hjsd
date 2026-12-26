"""installments.router：分期期次、延期和减免（HS-01-06）。"""
from __future__ import annotations


from functools import partial
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.idempotency import complete_idempotency
from app.core.database import get_db
from app.core.security import PERM_INSTALLMENT_WAIVE, PERM_INSTALLMENT_EXTEND, CurrentUser
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.trade_models.installment import InstallmentSchedule
from app.business.installments.schemas.operations import ScheduleExtendIn, ScheduleWaiveIn
from app.business.installments.schemas.outputs import ScheduleOut
from app.business.installments.queries.contract_access import get_installment
from app.business.installments.repayments.waive import waive_schedule as inst_waive
from app.business.installments.repayments.extend import extend_schedule as inst_extend
from app.core.actor import actor_name as _actor

from ._access import read_access
from .replay import reserve_installment_action
from .responses import schedule_output


router = APIRouter(tags=["HS-01 分期合约"])


@router.get("/installments/{installment_id}/schedules", response_model=list[ScheduleOut])
def list_schedules(
    installment_id: int,
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> list[ScheduleOut]:
    installment = get_installment(db, installment_id, _user)
    rows = db.scalars(
        select(InstallmentSchedule)
        .where(InstallmentSchedule.installment_id == installment_id)
        .order_by(InstallmentSchedule.period_no)
    ).all()
    return [schedule_output(row, installment.status) for row in rows]


def _change_schedule(
    installment_id: int, period_no: int, payload: ScheduleWaiveIn | ScheduleExtendIn,
    db: Session, user: CurrentUser, idempotency_key: str,
) -> ScheduleOut:
    if isinstance(payload, ScheduleWaiveIn):
        action = "waive"
        apply_change = partial(inst_waive, amount=payload.amount, waived_on=payload.waived_on)
    else:
        action = "extend"
        apply_change = partial(inst_extend, new_due_on=payload.new_due_on)
    installment, record, replay = reserve_installment_action(
        db, installment_id, user, f"schedules/{period_no}/{action}", idempotency_key, payload,
    )
    if replay is not None:
        return ScheduleOut.model_validate(replay)
    item = apply_change(
        db, installment_id, period_no=period_no, expected_revision=payload.expected_revision,
        actor=_actor(user), reason=payload.reason,
        form_extra=payload.form_extra, operator_user_ids=payload.operator_user_ids, user=user,
    )
    # 业务层在同一会话内锁定并更新该合约，直接使用变更后的状态。
    output = schedule_output(item, installment.status)
    complete_idempotency(record, output)
    return output


@router.post(
    "/installments/{installment_id}/schedules/{period_no}/waive",
    response_model=ScheduleOut,
)
def waive_schedule(
    installment_id: int,
    period_no: int,
    payload: ScheduleWaiveIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_WAIVE),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> ScheduleOut:
    return _change_schedule(installment_id, period_no, payload, db, user, idempotency_key)


@router.post(
    "/installments/{installment_id}/schedules/{period_no}/extend",
    response_model=ScheduleOut,
)
def extend_schedule(
    installment_id: int,
    period_no: int,
    payload: ScheduleExtendIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INSTALLMENT_EXTEND),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> ScheduleOut:
    return _change_schedule(installment_id, period_no, payload, db, user, idempotency_key)

__all__ = ["router"]
