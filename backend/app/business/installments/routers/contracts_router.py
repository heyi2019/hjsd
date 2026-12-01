"""installments.router：分期合约、收款、交付与逾期标记（HS-01-06）。"""
from __future__ import annotations

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.shared.order_access import get_order
from app.core.database import get_db
from app.core.schemas import PageOut
from app.core.errors import NotFound, PermissionDenied
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_FINANCE_READ,
    PERM_ORDER_CREATE,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.trade_models.cashflow import Cashflow
from app.business.installments.create_schema import InstallmentCreate, SaleInstallmentPlanIn, SaleInstallmentPlanOut, StockSaleIn
from app.business.installments.output_schema import InstallmentOut, InstallmentTotalsOut
from app.business.installments import create as inst_create
from app.business.installments.stock_sale import execute_stock_sale
from app.business.installments.create_details.plan import sale_installment_plan
from app.business.installments import queries as inst_queries
from app.core.actor import actor_name as _actor


router = APIRouter(tags=["HS-01 分期合约"])

read_access = require_permissions(PERM_ORDER_CREATE, PERM_FINANCE_READ, require_all=False)
manage = require_permissions(PERM_ORDER_CREATE)

from ._router_shared import _installment_output, _installment_outputs

@router.get("/installments", response_model=PageOut[InstallmentOut])
def list_installments_page(
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    sort_desc: bool = Query(default=True),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> PageOut[InstallmentOut]:
    filters = dict(status=status, order_id=order_id, contract_type=contract_type,
                   trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=_user)
    items = inst_queries.list_installments(db, **filters, limit=limit, offset=offset, sort_desc=sort_desc)
    return PageOut(items=_installment_outputs(db, items, include_details=True),
                   total=inst_queries.count_installments(db, **filters), limit=limit, offset=offset)

@router.get("/installments/totals", response_model=InstallmentTotalsOut)
def installment_totals(
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> InstallmentTotalsOut:
    """分期台合计：与 `/installments` 同一套筛选条件（含 contract_type），Decimal 聚合，前端不再 reduce。"""
    return InstallmentTotalsOut.model_validate(
        inst_queries.installment_totals(
            db,
            status=status,
            order_id=order_id,
            contract_type=contract_type,
            trade_date_from=trade_date_from,
            trade_date_to=trade_date_to,
            user=_user,
        )
    )

@router.post("/installments/plan", response_model=SaleInstallmentPlanOut)
def preview_sale_installment_plan(
    payload: SaleInstallmentPlanIn,
    _user: CurrentUser = manage,
) -> SaleInstallmentPlanOut:
    """计算库存售出的分期金额；前端只展示该服务端结果。"""
    return SaleInstallmentPlanOut.model_validate(
        sale_installment_plan(**payload.model_dump())
    )

@router.post("/installments/stock-sale", response_model=InstallmentOut, status_code=201)
def create_stock_sale(
    payload: StockSaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = manage,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentOut:
    """售出、建立合约与首付款在同一个请求事务中完成。"""
    if not (user.has(PERM_ORDER_EVENT_POST) or user.has(PERM_FINANCE_ORDER_EVENT_POST)):
        raise PermissionDenied("当前角色无权登记售出及分期收款")
    get_order(db, payload.order_id, user)
    if payload.down_payment > 0 and payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{payload.order_id}/installment-stock-sale", key=idempotency_key, payload=payload)
    if replay is not None:
        if payload.down_payment > 0:
            flow = db.scalar(select(Cashflow).where(
                Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == replay["inst_no"],
                Cashflow.category == "INSTALLMENT_PAYMENT",
            ).order_by(Cashflow.id.asc()).limit(1))
            if flow is None or not user.can_see_pool(flow.pool_id):
                raise NotFound("资金流水不存在")
        return InstallmentOut.model_validate(replay)
    item = execute_stock_sale(db, payload, user)
    result = _installment_output(db, item)
    complete_idempotency(record, result)
    return result


@router.post("/installments", response_model=InstallmentOut, status_code=201)
def create_installment(
    payload: InstallmentCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage,
) -> InstallmentOut:
    item = inst_create.create_installment(
        db,
        order_id=payload.order_id,
        contract_type=payload.contract_type,
        principal=payload.principal,
        down_payment=payload.down_payment,
        service_fee=payload.service_fee,
        periods=payload.periods,
        per_period_service_fee=payload.per_period_service_fee,
        per_period=payload.per_period,
        adjust_final_period=payload.adjust_final_period,
        first_due_on=payload.first_due_on,
        actor=_actor(user),
        user=user,
        note=payload.note,
        schedule=[item.model_dump() for item in payload.schedule] if payload.schedule else None,
        operator_user_ids=payload.operator_user_ids,
    )
    return _installment_output(db, item)

__all__ = ["router"]
