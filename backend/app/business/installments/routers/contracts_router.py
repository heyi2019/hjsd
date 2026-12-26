"""installments.router：分期合约创建与查询（HS-01-06）。"""
from __future__ import annotations

from datetime import date
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.shared.orders.order_access import get_order
from app.core.database import get_db
from app.core.schemas import PageOut
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_ORDER_CREATE, PERM_INVENTORY_SALE,
    PERM_ORDER_EVENT_POST,
    PERM_ORDER_SALE,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.trade_models.cashflow import Cashflow
from app.business.installments.queries.contract_access import get_installment
from app.business.installments.schemas.creation import InstallmentCreate, SaleInstallmentPlanIn, SaleInstallmentPlanOut, StockSaleIn
from app.business.installments.schemas.outputs import InstallmentOut, InstallmentTotalsOut
from app.business.installments.creation import create as inst_create
from app.business.installments.creation.stock_sale import execute_stock_sale
from app.business.installments.creation.plan import sale_installment_plan
from app.business.installments.queries.contracts import installment_page
from app.business.installments.queries.totals import collection_reminders, installment_totals as query_installment_totals
from app.core.actor import actor_name as _actor

from ._access import read_access
from ._filters import installment_filters
from .replay import visible_replay
from .responses import installment_details, installment_output


router = APIRouter(tags=["HS-01 分期合约"])

manage = require_permissions(PERM_ORDER_CREATE)


@router.get("/installments", response_model=PageOut[InstallmentOut])
def list_installments_page(
    filters: dict = Depends(installment_filters),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    sort_desc: bool = Query(default=True),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> PageOut[InstallmentOut]:
    today = date.today()
    items, total = installment_page(db, as_of=today, **filters, user=_user, limit=limit, offset=offset, sort_desc=sort_desc)
    rows = installment_details(db, items, _user, as_of=today)
    return PageOut(items=rows, total=total, limit=limit, offset=offset)


@router.get("/installments/totals", response_model=InstallmentTotalsOut)
def installment_totals(
    filters: dict = Depends(installment_filters),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> InstallmentTotalsOut:
    """分期台合计：与 `/installments` 同一套筛选条件（含 contract_type），Decimal 聚合，前端不再 reduce。"""
    today = date.today()
    return InstallmentTotalsOut.model_validate({
        **query_installment_totals(db, as_of=today, **filters, user=_user),
        "reminders": collection_reminders(db, as_of=today, **filters, user=_user),
    })


@router.post("/installments/plan", response_model=SaleInstallmentPlanOut)
def preview_sale_installment_plan(
    payload: SaleInstallmentPlanIn,
    _user: CurrentUser = require_permissions(PERM_ORDER_CREATE, PERM_INVENTORY_SALE, require_all=False),
) -> SaleInstallmentPlanOut:
    """计算库存售出的分期金额；前端只展示该服务端结果。"""
    return SaleInstallmentPlanOut.model_validate(
        sale_installment_plan(**payload.model_dump())
    )

@router.post("/installments/stock-sale", response_model=InstallmentOut, status_code=201)
def create_stock_sale(
    payload: StockSaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INVENTORY_SALE),
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> InstallmentOut:
    """售出、建立合约与首付款在同一个请求事务中完成。"""
    if not user.has(PERM_ORDER_SALE) or not (user.has(PERM_ORDER_EVENT_POST) or user.has(PERM_FINANCE_ORDER_EVENT_POST)):
        raise PermissionDenied("当前角色无权登记售出及分期收款")
    get_order(db, payload.order_id, user)
    if payload.down_payment > 0 and payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{payload.order_id}/installment-stock-sale", key=idempotency_key, payload=payload)
    if replay is not None:
        get_installment(db, replay["id"], user)
        if payload.down_payment > 0:
            flow = db.scalar(select(Cashflow).where(
                Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == replay["inst_no"],
                Cashflow.category == "INSTALLMENT_PAYMENT",
            ).order_by(Cashflow.id.asc()).limit(1))
            if flow is None or not user.can_see_pool(flow.pool_id):
                raise NotFound("资金流水不存在")
        return visible_replay(db, InstallmentOut.model_validate(replay), user)
    item = execute_stock_sale(db, payload, user)
    result = installment_output(db, item, user)
    complete_idempotency(record, result)
    return result


@router.post("/installments", response_model=InstallmentOut, status_code=201)
def create_installment(
    payload: InstallmentCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage,
) -> InstallmentOut:
    if payload.contract_type in {"STOCK_SALE", "PICKUP_SALE"}:
        raise Validation("分期请通过分期售出入口办理，确保售出及合约同步登记")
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
        schedule=payload.schedule,
        operator_user_ids=payload.operator_user_ids,
    )
    return installment_output(db, item, user)

__all__ = ["router"]
