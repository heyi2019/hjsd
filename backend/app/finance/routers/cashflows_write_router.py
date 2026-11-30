"""资金流水登记、修改和冲销 API。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import NotFound, Validation
from app.core.security import PERM_DEPOSIT_POST, PERM_ORDER_EVENT_POST, CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.finance import schemas
from app.finance.cashflow.output import _cashflow_out
from app.finance.cashflow.writes.create import create_cashflow as finance_create_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow as finance_reverse_cashflow
from app.finance.cashflow.writes.studio import delete_cashflow as finance_delete_cashflow, update_cashflow as finance_update_cashflow
from app.settings.auth.session import require_permissions
from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.shared.order_access import get_order

router = APIRouter(tags=["资金流水"])
post_deposit = require_permissions(PERM_DEPOSIT_POST)
post_rebate = require_permissions(PERM_ORDER_EVENT_POST)


def _assert_replay_access(db: Session, replay: dict, user: CurrentUser) -> None:
    flow = db.get(Cashflow, replay["id"], populate_existing=True)
    if flow is None or not user.can_see_pool(flow.pool_id):
        raise NotFound("资金流水不存在")
    if flow.order_id is not None:
        get_order(db, flow.order_id, user)


@router.post("/cashflows", response_model=schemas.CashflowOut, status_code=201)
def create_cashflow(
    payload: schemas.CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> schemas.CashflowOut:
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    if payload.order_id is not None:
        get_order(db, payload.order_id, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope="cashflows", key=idempotency_key, payload=payload)
    if replay is not None:
        _assert_replay_access(db, replay, user)
        return schemas.CashflowOut.model_validate(replay)
    flow = finance_create_cashflow(
        db,
        pool_id=payload.pool_id,
        occurred_on=payload.occurred_on,
        direction=payload.direction.strip().upper(),
        ledger_type=payload.ledger_type.strip().upper(),
        accounting_attribute=(
            payload.accounting_attribute.strip().upper()
            if payload.accounting_attribute
            else None
        ),
        category=payload.category,
        amount=payload.amount,
        operator_user_ids=payload.operator_user_ids,
        order_id=payload.order_id,
        note=payload.note,
        form_extra=payload.form_extra,
        form_extra_scope="REFUND" if payload.order_id is not None else None,
        actor=_actor(user),
        user=user,
    )
    result = _cashflow_out(db, flow)
    complete_idempotency(record, result)
    return result


@router.post("/orders/{order_id}/cashflows", response_model=schemas.CashflowOut, status_code=201)
def create_order_cashflow(
    order_id: int,
    payload: schemas.CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_rebate,
) -> schemas.CashflowOut:
    """登记订单关联的收入/支出资金明细，不新增业务事件。"""
    if payload.order_id is not None and payload.order_id != order_id:
        raise Validation(
            "资金明细关联订单与路径订单不一致",
            details={"field": "order_id", "order_id": order_id},
        )
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    get_order(db, order_id, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/cashflows", key=idempotency_key, payload=payload)
    if replay is not None:
        _assert_replay_access(db, replay, user)
        return schemas.CashflowOut.model_validate(replay)
    flow = finance_create_cashflow(
        db,
        pool_id=payload.pool_id,
        occurred_on=payload.occurred_on,
        direction=payload.direction.strip().upper(),
        ledger_type=payload.ledger_type.strip().upper(),
        accounting_attribute=(
            payload.accounting_attribute.strip().upper()
            if payload.accounting_attribute
            else None
        ),
        category=payload.category,
        amount=payload.amount,
        operator_user_ids=payload.operator_user_ids,
        order_id=order_id,
        note=payload.note,
        form_extra=payload.form_extra,
        form_extra_scope="REFUND",
        entry_source="ORDER_CASHFLOW",
        actor=_actor(user),
        user=user,
    )
    result = _cashflow_out(db, flow)
    complete_idempotency(record, result)
    return result


@router.put("/cashflows/{cashflow_id}", response_model=schemas.CashflowOut)
def update_cashflow(
    cashflow_id: int,
    payload: schemas.CashflowUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> schemas.CashflowOut:
    flow = finance_update_cashflow(
        db,
        cashflow_id,
        pool_id=payload.pool_id,
        occurred_on=payload.occurred_on,
        direction=payload.direction.strip().upper(),
        accounting_attribute=payload.accounting_attribute.strip().upper() if payload.accounting_attribute else None,
        category=payload.category,
        amount=payload.amount,
        note=payload.note,
        operator_user_ids=payload.operator_user_ids,
        form_extra=payload.form_extra,
        actor=_actor(user),
        user=user,
    )
    return _cashflow_out(db, flow)


@router.delete("/cashflows/{cashflow_id}", status_code=204, response_model=None)
def delete_cashflow(
    cashflow_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> None:
    finance_delete_cashflow(db, cashflow_id, actor=_actor(user), user=user)


@router.post("/cashflows/{cashflow_id}/reverse", response_model=schemas.CashflowOut)
def reverse_cashflow(
    cashflow_id: int,
    payload: schemas.CashflowReverse,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> schemas.CashflowOut:
    flow = finance_reverse_cashflow(
        db,
        cashflow_id,
        reversed_on=payload.reversed_on,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    return _cashflow_out(db, flow)
