"""订单分润配置 HTTP 接口（薄壳）。

接口只保存利润归属配置，不创建资金流水；读取、写入和换算由对应模块负责。
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import (
    PERM_ORDER_ALLOCATION_MANAGE, PERM_POLICY_MANAGE, PERM_POLICY_READ, PERM_POLICY_START_DATE, CurrentUser,
)
from app.settings.auth.session import get_current_user, require_permissions
from . import schemas
from .write import prepare_form_allocations, set_allocations as save_allocations
from .view import get_allocations_view
from app.core.write_revision import write_revision
from .terms import convert_action_allocation
from .rule_write import save_rule
from .rules import list_rules
from .start_date import read_start_date, update_start_date

router = APIRouter(tags=["profit-allocation"])
manage_access = require_permissions(PERM_POLICY_MANAGE)


def allocation_reader(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if not user.can_view_order_allocation():
        raise PermissionDenied("当前角色无权查看订单分润")
    return user


def allocation_editor(user: CurrentUser = Depends(allocation_reader)) -> CurrentUser:
    if not user.has(PERM_ORDER_ALLOCATION_MANAGE):
        raise PermissionDenied("当前角色无权编辑订单分润")
    return user


@router.get("/profit-allocation/start-date", response_model=schemas.ProfitStartDateOut)
def get_profit_start_date(db: Annotated[Session, Depends(get_db)], user: CurrentUser = require_permissions(PERM_POLICY_READ)):
    del user
    return {"start_date": read_start_date(db)}


@router.put("/profit-allocation/start-date", response_model=schemas.ProfitStartDateOut)
def put_profit_start_date(payload: schemas.ProfitStartDateUpdate, db: Annotated[Session, Depends(get_db)], user: CurrentUser = require_permissions(PERM_POLICY_START_DATE)):
    return {"start_date": update_start_date(db, payload.start_date, payload.expected_start_date, user.username)}


@router.get("/profit-allocation/rules", response_model=list[schemas.ProfitRuleOut])
def get_profit_rules(db: Annotated[Session, Depends(get_db)], user: CurrentUser = require_permissions(PERM_POLICY_READ)):
    del user
    return list_rules(db)


@router.post("/profit-allocation/rules", response_model=schemas.ProfitRuleOut, status_code=201)
def create_profit_rule(payload: schemas.ProfitRuleIn, db: Annotated[Session, Depends(get_db)], user: CurrentUser = manage_access):
    return save_rule(db, **payload.model_dump(), actor=user.username)


@router.put("/profit-allocation/rules/{rule_id}", response_model=schemas.ProfitRuleOut)
def update_profit_rule(rule_id: int, payload: schemas.ProfitRuleUpdateIn, db: Annotated[Session, Depends(get_db)], user: CurrentUser = manage_access):
    return save_rule(db, **payload.model_dump(), rule_id=rule_id, actor=user.username)


def _allocation_response(view: dict) -> schemas.ProfitAllocationListOut:
    return schemas.ProfitAllocationListOut(
        revision=write_revision(view),
        items=[schemas.ProfitAllocationOut.model_validate(item) for item in view["items"]],
        total=view["total"],
        order_profit=view["order_profit"],
        company_rate=view["company_rate"],
        company_rate_editable=view["company_rate_editable"],
        rule_configured=view["rule_configured"],
        needs_adjustment=view["needs_adjustment"],
        allocation_allowed=view["allocation_allowed"],
        allocation_block_reason=view["allocation_block_reason"],
        profit_rule=view["profit_rule"],
        sale_date=view["sale_date"],
        remainder_recipient=view["remainder_recipient"],
        allocatable_profit=view["allocatable_profit"],
        totals_by_type=view["totals_by_type"],
        action_candidates=view["action_candidates"],
        override_flags=view["override_flags"],
        form_rows=view["form_rows"],
    )


@router.get("/orders/{order_id}/profit-allocations", response_model=schemas.ProfitAllocationListOut)
def list_allocations(
    order_id: int,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = Depends(allocation_reader),
) -> schemas.ProfitAllocationListOut:
    view = get_allocations_view(db, order_id, user=user)
    return _allocation_response(view)


@router.post(
    "/orders/{order_id}/profit-allocations/convert",
    response_model=schemas.ProfitAllocationConvertOut,
)
def convert_allocation_value(
    order_id: int,
    payload: schemas.ProfitAllocationConvertIn,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = Depends(allocation_editor),
) -> schemas.ProfitAllocationConvertOut:
    converted = convert_action_allocation(
        db,
        order_id,
        direction=payload.direction,
        value=payload.value,
        user=user,
    )
    return schemas.ProfitAllocationConvertOut(value=converted)


@router.put("/orders/{order_id}/profit-allocations", response_model=schemas.ProfitAllocationListOut)
def set_allocations(
    order_id: int,
    payload: schemas.ProfitAllocationSet,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = Depends(allocation_editor),
) -> schemas.ProfitAllocationListOut:
    items = [item.model_dump() for item in payload.items]
    if payload.amounts_changed is not None:
        items = prepare_form_allocations(
            db, order_id, items=items, amounts_changed=payload.amounts_changed,
            rates_changed=payload.rates_changed, expected_order_profit=payload.expected_order_profit, user=user,
        )
    save_allocations(
        db,
        order_id,
        expected_revision=payload.expected_revision,
        items=items,
        actor=user.username,
        form_extra=payload.form_extra,
        remainder_recipient=payload.remainder_recipient.model_dump() if payload.remainder_recipient else None,
        user=user,
    )
    view = get_allocations_view(db, order_id, user=user)
    return _allocation_response(view)


__all__ = ["router"]
