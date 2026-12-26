"""商户押金 API。"""
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.foundation import Pool

from app.shared.orders.order_access import get_order
from app.shared.idempotency import confirmed_response, reserve_idempotency, complete_idempotency
from app.core.database import get_db
from app.core.schemas import MAX_DATABASE_ID
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import (
    PERM_DEPOSIT_POST, PERM_DEPOSIT_LINK, PERM_COUNTERPARTY_READ,
    PERM_DEPOSIT_UPDATE,
    PERM_DEPOSIT_RELEASE,
    PERM_DEPOSIT_LOSS,
    PERM_DEPOSIT_READ,
    PERM_DEPOSIT_READ_STUDIO,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.trade_models.deposit_rebate import Deposit
from app.finance.deposits.deposit_schemas import DepositCounterpartyLink, DepositCreate, DepositLoss, DepositOut, DepositPage, DepositTotals, DepositReturn, DepositUpdate
from app.finance.cashflow.cashflow_schemas import CashflowOut
from app.finance.deposits.lifecycle import (
    lose_deposit as finance_lose_deposit,
    return_deposit as finance_return_deposit,
)
from app.finance.deposits.reads import outstanding_deposits, deposit_summary, list_deposits as finance_list_deposits
from app.finance.deposits.writes import (
    create_deposit as finance_create_deposit,
    delete_deposit as finance_delete_deposit,
    update_deposit as finance_update_deposit,
    link_deposit_counterparty as finance_link_deposit_counterparty,
)
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.user_identity import actor_display_names

from app.core.actor import actor_name as _actor
from app.finance.cashflow.output import cashflow_model_out
from app.finance.deposits.output import deposit_order_numbers, _deposit_action_histories, _deposit_counterparty_labels, _deposit_customer_numbers, _deposit_out, _deposit_replay_out

router = APIRouter(tags=["商户押金"])
read_access = require_permissions(PERM_DEPOSIT_READ, PERM_DEPOSIT_READ_STUDIO, require_all=False)
post_deposit = require_permissions(PERM_DEPOSIT_POST, "deposit.post.studio", require_all=False)
edit_deposit = require_permissions(PERM_DEPOSIT_UPDATE, "deposit.update.studio", require_all=False)
release_access = require_permissions(PERM_DEPOSIT_RELEASE, "deposit.release.studio", require_all=False)
loss_access = require_permissions(PERM_DEPOSIT_LOSS, "deposit.loss.studio", require_all=False)

@router.get("/deposits/page", response_model=DepositPage)
def page_deposits(
    record_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    outstanding_only: bool = False,
    age: int | None = Query(default=None, ge=0, le=3),
    by_amount: bool = False,
    by_due: bool = False,
    due: Literal["overdue", "today", "week", "missing"] | None = None,
    pool_id: int | None = Query(default=None, gt=0, le=MAX_DATABASE_ID),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    user: CurrentUser = read_access,
) -> DepositPage:
    held = {}
    matched_held = None
    if record_id is None and (outstanding_only or age is not None):
        items, total, held, matched_held = outstanding_deposits(db, pool_id=pool_id, user=user, limit=limit, offset=offset, by_amount=by_amount, due=due, by_due=by_due, age=age)
    else:
        items, total = finance_list_deposits(db, pool_id=pool_id, record_id=record_id, user=user, limit=limit, offset=offset)
    operators = list_operation_operators_bulk(db, entity_type="deposit", entity_ids=[item.id for item in items])
    histories = _deposit_action_histories(db, [item.id for item in items])
    creators = actor_display_names(db, [item.created_by for item in items if item.created_by])
    counterparty_labels = _deposit_counterparty_labels(db, items)
    customer_numbers = _deposit_customer_numbers(db, items, user)
    rows = [
        _deposit_out(item, db, operation_operators=operators.get(str(item.id), []),
                     action_history=histories.get(str(item.id), []), creator_names=creators,
                     counterparty_labels=counterparty_labels, customer_numbers=customer_numbers, user=user)
        for item in items
    ]
    order_numbers = deposit_order_numbers(db, items, user)
    pool_ids = {row.pool_id for row in rows}
    pool_names = dict(db.execute(select(Pool.id, Pool.name).where(Pool.id.in_(pool_ids))).all()) if pool_ids else {}
    for row in rows:
        row.pool_name = pool_names.get(row.pool_id)
        row.source_order_no = order_numbers.get(row.source_order_id)
        row.held_as_of_today = held.get(row.id)
    totals = DepositTotals(matched_held=matched_held, **deposit_summary(db, pool_id=pool_id, user=user))
    return DepositPage(items=rows, total=total, limit=limit, offset=offset, totals=totals)



def _require_ledger_grant(user: CurrentUser, ledger: str, permission: str) -> None:
    if not user.has(permission + (".studio" if ledger == "STUDIO" else "")):
        raise PermissionDenied("当前角色无权办理该账簿的押金操作")


def _check_create_access(db: Session, payload: DepositCreate, user: CurrentUser) -> None:
    _require_ledger_grant(user, payload.ledger_type, PERM_DEPOSIT_POST)
    if not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    if payload.source_order_id is not None and payload.ledger_type == "BUSINESS":
        get_order(db, payload.source_order_id, user)


def _check_deposit_access(db: Session, deposit_id: int, user: CurrentUser, permission: str) -> None:
    deposit = db.get(Deposit, deposit_id, populate_existing=True, with_for_update=True)
    if deposit is None or not user.can_see_pool(deposit.pool_id):
        raise NotFound("押金不存在", details={"deposit_id": deposit_id})
    _require_ledger_grant(user, deposit.ledger_type, permission)
    if deposit.source_order_id is not None:
        get_order(db, deposit.source_order_id, user)


@router.post("/deposits/confirmation", response_model=DepositOut | None)
def confirm_create_deposit(
    payload: DepositCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> DepositOut | None:
    _check_create_access(db, payload, user)
    saved = confirmed_response(
        db, user_id=user.id, scope="deposits", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    _check_deposit_access(db, saved["id"], user, PERM_DEPOSIT_POST)
    return _deposit_replay_out(saved, db, user)


@router.post("/deposits", response_model=DepositOut, status_code=201)
def create_deposit(
    payload: DepositCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_deposit,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> DepositOut:
    _check_create_access(db, payload, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope="deposits", key=idempotency_key, payload=payload)
    if replay is not None:
        _check_deposit_access(db, replay["id"], user, PERM_DEPOSIT_POST)
        return _deposit_replay_out(replay, db, user)
    item = finance_create_deposit(
        db,
        pool_id=payload.pool_id,
        amount=payload.amount,
        paid_on=payload.paid_on,
        actor=_actor(user),
        ledger_type=payload.ledger_type,
        counterparty_id=payload.counterparty_id,
        customer_id=payload.customer_id,
        customer_input=payload.customer_input,
        counterparty_input=payload.counterparty_input,
        source_order_id=payload.source_order_id,
        expected_release_on=payload.expected_release_on,
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
        proof_images=payload.proof_images,
    )
    response = _deposit_out(item, db, user=user)
    complete_idempotency(record, response)
    return response


@router.put("/deposits/{deposit_id}", response_model=DepositOut)
def update_deposit(
    deposit_id: int,
    payload: DepositUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = edit_deposit,
    *, idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> DepositOut:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_UPDATE)
    _require_ledger_grant(user, payload.ledger_type, PERM_DEPOSIT_UPDATE)
    record = None
    if idempotency_key is not None:
        if not user.can_see_pool(payload.pool_id):
            raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
        record, replay = reserve_idempotency(
            db, user_id=user.id, scope=f"deposits/{deposit_id}/edit", key=idempotency_key, payload=payload,
        )
        if replay is not None:
            return _deposit_replay_out(replay, db, user)
    elif any(draft and draft.resolution and draft.resolution.action == "NEW" for draft in (payload.counterparty_input, payload.customer_input)):
        raise Validation("另建同名档案时必须提供 Idempotency-Key")
    item = finance_update_deposit(
        db,
        deposit_id,
        pool_id=payload.pool_id,
        amount=payload.amount,
        paid_on=payload.paid_on,
        expected_revision=payload.expected_revision,
        actor=_actor(user),
        ledger_type=payload.ledger_type,
        **({"counterparty_id": payload.counterparty_id} if "counterparty_id" in payload.model_fields_set else {}),
        **({"customer_id": payload.customer_id} if "customer_id" in payload.model_fields_set else {}),
        customer_input=payload.customer_input,
        counterparty_input=payload.counterparty_input,
        source_order_id=payload.source_order_id,
        expected_release_on=payload.expected_release_on,
        note=payload.note,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        user=user,
    )
    response = _deposit_out(item, db, user=user)
    if record is not None:
        complete_idempotency(record, response)
    return response


@router.patch("/deposits/{deposit_id}/counterparty", response_model=DepositOut)
def link_deposit_counterparty(deposit_id: int, payload: DepositCounterpartyLink,
                              db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_COUNTERPARTY_READ)) -> DepositOut:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_LINK)
    return _deposit_out(finance_link_deposit_counterparty(db, deposit_id, payload.counterparty_id,
                                                          actor=_actor(user), user=user), db, user=user)


@router.delete("/deposits/{deposit_id}", status_code=204, response_model=None)
def delete_deposit(
    deposit_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = edit_deposit,
) -> None:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_UPDATE)
    finance_delete_deposit(db, deposit_id, actor=_actor(user), user=user)



@router.post("/deposits/{deposit_id}/returns/confirmation", response_model=DepositOut | None)
def confirm_return_deposit(
    deposit_id: int,
    payload: DepositReturn,
    db: Session = Depends(get_db),
    user: CurrentUser = release_access,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> DepositOut | None:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_RELEASE)
    saved = confirmed_response(
        db, user_id=user.id, scope=f"deposits/{deposit_id}/returns", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    return _deposit_replay_out(saved, db, user)


@router.post("/deposits/{deposit_id}/returns", response_model=DepositOut)
def return_deposit(
    deposit_id: int,
    payload: DepositReturn,
    db: Session = Depends(get_db),
    user: CurrentUser = release_access,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> DepositOut:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_RELEASE)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"deposits/{deposit_id}/returns", key=idempotency_key, payload=payload)
    if replay is not None:
        return _deposit_replay_out(replay, db, user)
    item = finance_return_deposit(
        db,
        deposit_id,
        amount=payload.amount,
        released_on=payload.released_on,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        expected_revision=payload.expected_revision,
        actor=_actor(user),
        user=user,
        proof_images=payload.proof_images,
    )
    response = _deposit_out(item, db, user=user)
    complete_idempotency(record, response)
    return response


@router.post("/deposits/{deposit_id}/losses/confirmation", response_model=CashflowOut | None)
def confirm_lose_deposit(
    deposit_id: int,
    payload: DepositLoss,
    db: Session = Depends(get_db),
    user: CurrentUser = loss_access,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> CashflowOut | None:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_LOSS)
    saved = confirmed_response(
        db, user_id=user.id, scope=f"deposits/{deposit_id}/losses", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    return CashflowOut.model_validate(saved)


@router.post("/deposits/{deposit_id}/losses", response_model=CashflowOut)
def lose_deposit(
    deposit_id: int,
    payload: DepositLoss,
    db: Session = Depends(get_db),
    user: CurrentUser = loss_access,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> CashflowOut:
    _check_deposit_access(db, deposit_id, user, PERM_DEPOSIT_LOSS)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"deposits/{deposit_id}/losses", key=idempotency_key, payload=payload)
    if replay is not None:
        return CashflowOut.model_validate(replay)
    flow = finance_lose_deposit(
        db,
        deposit_id,
        amount=payload.amount,
        lost_on=payload.lost_on,
        category=payload.category,
        reason=payload.reason,
        form_extra=payload.form_extra,
        operator_user_ids=payload.operator_user_ids,
        expected_revision=payload.expected_revision,
        actor=_actor(user),
        user=user,
        proof_images=payload.proof_images,
    )
    response = cashflow_model_out(db, flow)
    complete_idempotency(record, response)
    return response


# --------------------------------------------------------------------- 返点
