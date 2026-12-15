"""订单分润配置 HTTP 接口（薄壳）。

接口只保存利润归属配置，不创建资金流水；读取、写入和换算由对应模块负责。
"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import PERM_ORDER_CREATE, PERM_POLICY_MANAGE, CurrentUser
from app.settings.auth.session import require_permissions
from . import schemas
from .write import prepare_form_allocations, set_allocations as save_allocations
from .view import get_allocations_view
from .terms import convert_action_allocation
from .rule_write import save_rule
from .rules import list_rules
from .start_date import read_start_date, update_start_date

router = APIRouter(tags=["profit-allocation"])
manage_access = require_permissions(PERM_POLICY_MANAGE)
read_access = require_permissions(PERM_ORDER_CREATE)


@router.get("/profit-allocation/start-date", response_model=schemas.ProfitStartDateOut)
def get_profit_start_date(db: Annotated[Session, Depends(get_db)], user: CurrentUser = manage_access):
    del user
    return {"start_date": read_start_date(db)}


@router.put("/profit-allocation/start-date", response_model=schemas.ProfitStartDateOut)
def put_profit_start_date(payload: schemas.ProfitStartDateUpdate, db: Annotated[Session, Depends(get_db)], user: CurrentUser = manage_access):
    return {"start_date": update_start_date(db, payload.start_date, payload.expected_start_date, user.username)}


@router.get("/profit-allocation/rules", response_model=list[schemas.ProfitRuleOut])
def get_profit_rules(db: Annotated[Session, Depends(get_db)], user: CurrentUser = manage_access):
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
    user: CurrentUser = read_access,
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
    user: CurrentUser = manage_access,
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
    user: CurrentUser = manage_access,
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
        items=items,
        actor=user.username,
        form_extra=payload.form_extra,
        remainder_recipient=payload.remainder_recipient.model_dump() if payload.remainder_recipient else None,
        user=user,
    )
    view = get_allocations_view(db, order_id, user=user)
    return _allocation_response(view)


__all__ = ["router"]
