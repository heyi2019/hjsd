"""资金流水登记、修改和冲销 API。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import (
    CAPITAL_PERMISSIONS, PERM_FINANCE_ORDER_EVENT_POST, PERM_ORDER_EVENT_POST, PERM_STUDIO_CREATE,
    PERM_STUDIO_DELETE, PERM_STUDIO_UPDATE, CurrentUser,
)
from app.domain.enums import AccountingAttribute
from app.domain.cashflow_attributes import manual_order_cashflow_error, normalize_cashflow_category
from app.domain.trade_models.cashflow import Cashflow
from app.finance.attributes import MANUAL_EXCLUDED_CATEGORIES, STUDIO_CAPITAL
from app.finance.cashflow.cashflow_schemas import CashflowCreate, CashflowOut, CashflowUpdate, StudioCashflowDelete
from app.finance.cashflow.output import cashflow_model_out
from app.finance.cashflow.writes.create import create_cashflow as finance_create_cashflow
from app.finance.cashflow.writes.studio import delete_cashflow as finance_delete_cashflow, update_cashflow as finance_update_cashflow
from app.settings.auth.session import require_permissions
from app.shared.idempotency import confirmed_response, reserve_idempotency, complete_idempotency
from app.shared.orders.order_access import get_order

router = APIRouter(tags=["资金流水"])
post_cashflow = require_permissions(*CAPITAL_PERMISSIONS, PERM_STUDIO_CREATE, PERM_FINANCE_ORDER_EVENT_POST, require_all=False)
edit_studio = require_permissions(PERM_STUDIO_UPDATE)
delete_studio = require_permissions(PERM_STUDIO_DELETE)
post_rebate = require_permissions(PERM_ORDER_EVENT_POST)


def _assert_entry_access(payload: CashflowCreate, user: CurrentUser) -> None:
    studio = payload.ledger_type.strip().upper() == "STUDIO" and payload.order_id is None
    required = PERM_STUDIO_CREATE if studio else PERM_FINANCE_ORDER_EVENT_POST
    capital = STUDIO_CAPITAL.get(payload.category.strip()) if studio else None
    if capital:
        required = capital[1]
    if not user.has(required):
        raise PermissionDenied("当前角色无权登记该类流水", details={"required": [required]})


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
    direction = payload.direction.strip().upper()
    ledger = payload.ledger_type.strip().upper()
    category = normalize_cashflow_category(payload.category)
    attribute = payload.accounting_attribute.strip().upper() if payload.accounting_attribute else None
    if order_id is not None:
        if error := manual_order_cashflow_error(category, direction, attribute):
            raise Validation(error)
    elif ledger == "BUSINESS":
        # 无订单的手工收支也不能代替专项单据，普通收支仍可沿用自身核算属性。
        if category in (*MANUAL_EXCLUDED_CATEGORIES, "DEPOSIT_CANCEL", "REVERSAL") or attribute in {
            AccountingAttribute.DEPOSIT, AccountingAttribute.INTERNAL_TRANSFER,
            AccountingAttribute.REBATE_INCOME, AccountingAttribute.REVERSAL,
        }:
            raise Validation("手工收支不能登记划转、押金、返点或冲销流水")
    flow = finance_create_cashflow(
        db,
        pool_id=payload.pool_id,
        occurred_on=payload.occurred_on,
        direction=direction,
        ledger_type=ledger,
        accounting_attribute=attribute,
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
        proof_images=payload.proof_images,
    )
    result = cashflow_model_out(db, flow)
    complete_idempotency(record, result)
    return result



@router.post("/cashflows/confirmation", response_model=CashflowOut | None)
def confirm_create_cashflow(
    payload: CashflowCreate,
    idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
    db: Session = Depends(get_db),
    user: CurrentUser = post_cashflow,
) -> CashflowOut | None:
    _assert_entry_access(payload, user)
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
    user: CurrentUser = post_cashflow,
) -> CashflowOut:
    _assert_entry_access(payload, user)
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
    user: CurrentUser = edit_studio,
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
        **({"note": payload.note} if "note" in payload.model_fields_set else {}),
        operator_user_ids=payload.operator_user_ids,
        form_extra=payload.form_extra,
        expected_revision=payload.expected_revision,
        actor=_actor(user),
        user=user,
    )
    return cashflow_model_out(db, flow)


@router.delete("/cashflows/{cashflow_id}", status_code=204, response_model=None)
def delete_cashflow(
    cashflow_id: int,
    payload: StudioCashflowDelete,
    db: Session = Depends(get_db),
    user: CurrentUser = delete_studio,
) -> None:
    finance_delete_cashflow(db, cashflow_id, expected=payload.expected, expected_revision=payload.expected_revision,
                            actor=_actor(user), user=user)
