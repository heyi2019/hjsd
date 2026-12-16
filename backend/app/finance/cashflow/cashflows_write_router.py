"""资金流水登记、修改和冲销 API。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import NotFound, Validation
from app.core.security import PERM_DEPOSIT_POST, PERM_ORDER_EVENT_POST, CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.finance.cashflow.cashflow_schemas import CashflowCreate, CashflowOut, CashflowUpdate, StudioCashflowDelete
from app.finance.cashflow.output import cashflow_model_out
from app.finance.cashflow.writes.create import create_cashflow as finance_create_cashflow
from app.finance.cashflow.writes.studio import delete_cashflow as finance_delete_cashflow, update_cashflow as finance_update_cashflow
from app.settings.auth.session import require_permissions
from app.shared.idempotency import confirmed_response, reserve_idempotency, complete_idempotency
from app.shared.orders.order_access import get_order

router = APIRouter(tags=["资金流水"])
post_deposit = require_permissions(PERM_DEPOSIT_POST)
post_rebate = require_permissions(PERM_ORDER_EVENT_POST)


def _assert_replay_access(db: Session, replay: dict, user: CurrentUser) -> None:
    flow = db.get(Cashflow, replay["id"], populate_existing=True)
    if flow is None or flow.deleted_at is not None or not user.can_see_pool(flow.pool_id):
        raise NotFound("资金流水不存在")
    if flow.order_id is not None:
        get_order(db, flow.order_id, user)


def _create_cashflow_result(
    db: Session, payload: CashflowCreate, user: CurrentUser, *,
    order_id: int | None, idempotency_key: str, scope: str, entry_source: str | None = None,
) -> CashflowOut:
    record, replay = reserve_idempotency(db, user_id=user.id, scope=scope, key=idempotency_key, payload=payload)
    if replay is not None:
        _assert_replay_access(db, replay, user)
        return CashflowOut.model_validate(replay)
    flow = finance_create_cashflow(
        db,
        pool_id=payload.pool_id,
        occurred_on=payload.occurred_on,
        direction=payload.direction.strip().upper(),
        ledger_type=payload.ledger_type.strip().upper(),
        accounting_attribute=payload.accounting_attribute.strip().upper() if payload.accounting_attribute else None,
        category=payload.category,
        amount=payload.amount,
        operator_user_ids=payload.operator_user_ids,
        order_id=order_id,
        note=payload.note,
        form_extra=payload.form_extra,
        form_extra_scope="REFUND" if order_id is not None else None,
        entry_source=entry_source,
        actor=_actor(user),
        user=user,
    )
    result = cashflow_model_out(db, flow)
    complete_idempotency(record, result)
    return result



@router.post("/cashflows/confirmation", response_model=CashflowOut | None)
def confirm_create_cashflow(
    payload: CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> CashflowOut | None:
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    if payload.order_id is not None:
        get_order(db, payload.order_id, user)
    saved = confirmed_response(
        db, user_id=user.id, scope="cashflows", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    _assert_replay_access(db, saved, user)
    return CashflowOut.model_validate(saved)


@router.post("/cashflows", response_model=CashflowOut, status_code=201)
def create_cashflow(
    payload: CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> CashflowOut:
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    if payload.order_id is not None:
        get_order(db, payload.order_id, user)
    return _create_cashflow_result(db, payload, user, order_id=payload.order_id,
                                   idempotency_key=idempotency_key, scope="cashflows")



@router.post("/orders/{order_id}/cashflows/confirmation", response_model=CashflowOut | None)
def confirm_create_order_cashflow(
    order_id: int,
    payload: CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_rebate,
) -> CashflowOut | None:
    if payload.order_id is not None and payload.order_id != order_id:
        raise Validation(
            "资金明细关联订单与路径订单不一致",
            details={"field": "order_id", "order_id": order_id},
        )
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    get_order(db, order_id, user)
    saved = confirmed_response(
        db, user_id=user.id, scope=f"orders/{order_id}/cashflows", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    _assert_replay_access(db, saved, user)
    return CashflowOut.model_validate(saved)


@router.post("/orders/{order_id}/cashflows", response_model=CashflowOut, status_code=201)
def create_order_cashflow(
    order_id: int,
    payload: CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_rebate,
) -> CashflowOut:
    """登记订单关联的收入/支出资金明细，不新增业务事件。"""
    if payload.order_id is not None and payload.order_id != order_id:
        raise Validation(
            "资金明细关联订单与路径订单不一致",
            details={"field": "order_id", "order_id": order_id},
        )
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    get_order(db, order_id, user)
    return _create_cashflow_result(db, payload, user, order_id=order_id,
                                   idempotency_key=idempotency_key, scope=f"orders/{order_id}/cashflows",
                                   entry_source="ORDER_CASHFLOW")


@router.put("/cashflows/{cashflow_id}", response_model=CashflowOut)
def update_cashflow(
    cashflow_id: int,
    payload: CashflowUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> CashflowOut:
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
    return cashflow_model_out(db, flow)


@router.delete("/cashflows/{cashflow_id}", status_code=204, response_model=None)
def delete_cashflow(
    cashflow_id: int,
    payload: StudioCashflowDelete,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
) -> None:
    finance_delete_cashflow(db, cashflow_id, expected=payload.expected, actor=_actor(user), user=user)
