"""返点登记与查询 API。"""
from typing import Annotated
from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import (
    PERM_FINANCE_READ,
    PERM_ORDER_CREATE,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.finance.rebate.rebate_schemas import RebateCreate, RebateOut, RebateUpdate
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.finance.rebate.rebate_access import get_rebate as finance_get_rebate, list_rebates as finance_list_rebates
from app.finance.rebate.rebate_create import create_rebate as finance_create_rebate
from app.finance.rebate.rebates import update_rebate as finance_update_rebate
from app.shared.orders.order_access import get_order
from app.shared.idempotency import confirmed_response, reserve_idempotency, complete_idempotency
from app.shared.orders.rebate_links import active_rebate_filter, rebate_timestamps
from app.shared.operator_display import OperatorDisplay

from app.core.actor import actor_name as _actor


def _rebate_outputs(db: Session, items: list[RebateRecord]) -> list[RebateOut]:
    timestamps = rebate_timestamps(db, items)
    operators = OperatorDisplay.load(db, ((item.operator_user_ids, item.created_by) for item in items))
    return [
        RebateOut.model_validate({
            **vars(item),
            "collected_at": timestamps[item.rebate_no],
            "operator": operators.label(item.operator_user_ids, item.created_by),
        })
        for item in items
    ]


router = APIRouter(tags=["返点"])
read_access = require_permissions(PERM_FINANCE_READ, PERM_ORDER_CREATE, require_all=False)
post_rebate = require_permissions(PERM_ORDER_EVENT_POST)

@router.get("/rebates", response_model=list[RebateOut])
def list_rebates(
    source_order_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> list[RebateOut]:
    items = finance_list_rebates(db, source_order_id=source_order_id, user=_user)
    return _rebate_outputs(db, items)


@router.get("/rebates/{rebate_id}", response_model=RebateOut)
def get_rebate(
    rebate_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> RebateOut:
    item = finance_get_rebate(db, rebate_id, user=user)
    if db.scalar(select(RebateRecord.id).where(RebateRecord.id == item.id, active_rebate_filter())) is None:
        raise NotFound("返点记录不存在", details={"rebate_record_id": rebate_id})
    return _rebate_outputs(db, [item])[0]



@router.post("/rebates/confirmation", response_model=RebateOut | None)
def confirm_create_rebate(
    payload: RebateCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_rebate,
) -> RebateOut | None:
    get_order(db, payload.source_order_id, user)
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    saved = confirmed_response(
        db, user_id=user.id, scope="rebates", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    return get_rebate(saved["id"], db, user)


@router.post("/rebates", response_model=RebateOut, status_code=201)
def create_rebate(
    payload: RebateCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_rebate,
) -> RebateOut:
    get_order(db, payload.source_order_id, user)
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    record, replay = reserve_idempotency(db, user_id=user.id, scope="rebates", key=idempotency_key, payload=payload)
    if replay is not None:
        return RebateOut.model_validate(replay)
    item = finance_create_rebate(
        db,
        source_order_id=payload.source_order_id,
        rebate_type=payload.rebate_type,
        amount=payload.amount,
        pool_id=payload.pool_id,
        collected_on=payload.collected_on,
        actor=_actor(user),
        operator_user_ids=payload.operator_user_ids,
        channel=payload.channel,
        note=payload.note,
        form_extra=payload.form_extra,
        user=user,
    )
    result = _rebate_outputs(db, [item])[0]
    complete_idempotency(record, result)
    return result


@router.patch("/rebates/{rebate_id}", response_model=RebateOut)
def update_rebate(
    rebate_id: int,
    payload: RebateUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_rebate,
) -> RebateOut:
    item = finance_update_rebate(db, rebate_id, actor=_actor(user), user=user, **payload.model_dump(exclude_unset=True))
    return _rebate_outputs(db, [item])[0]


__all__ = ["router"]
