from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Literal
from pydantic import BaseModel, Field
from app.core.schemas import DatabaseId, RequestModel
from app.business.orders.actions.stock_sale_schema import SaleProofInput
from app.business.orders.participant_schema import CustomerDraftInput


MAX_INSTALLMENT_PERIODS = 120


class ScheduleCreate(RequestModel):
    period_no: int = Field(ge=1, strict=True)
    due_on: date
    service_fee_rate: Decimal = Decimal("0")


class SaleInstallmentPlanIn(RequestModel):
    sale_amount: Decimal = Field(ge=0)
    down_payment: Decimal = Field(default=Decimal("0"), ge=0)
    service_fee: Decimal = Field(default=Decimal("0"), ge=0)
    periods: int = Field(gt=0, le=MAX_INSTALLMENT_PERIODS, strict=True)
    per_period: Decimal | None = Field(default=None, ge=0)


class SaleInstallmentPlanOut(BaseModel):
    principal: Decimal
    down_payment: Decimal
    service_fee: Decimal
    periods: int
    base_amount: Decimal
    total_schedule_amount: Decimal
    per_period: Decimal
    last_period: Decimal
    per_period_service_fee: Decimal
    per_period_matches: bool | None = None


class InstallmentCreate(RequestModel):
    order_id: DatabaseId
    contract_type: str = Field(
        description="新分期请通过分期售出入口办理；PICKUP_SALE 和 CONSIGNMENT_SALE 仅供历史读取"
    )
    principal: Decimal = Decimal("0")
    down_payment: Decimal = Decimal("0")
    # 省略或传 0 均表示不收服务费。
    service_fee: Decimal | None = None
    periods: int = Field(gt=0, le=MAX_INSTALLMENT_PERIODS, strict=True)
    per_period_service_fee: Decimal = Decimal("0")
    per_period: Decimal = Decimal("0")
    adjust_final_period: bool = Field(default=False, strict=True)
    first_due_on: date
    note: str | None = None
    schedule: list[ScheduleCreate] | None = Field(default=None, max_length=MAX_INSTALLMENT_PERIODS)
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class StockSaleIn(InstallmentCreate, SaleProofInput):
    contract_type: Literal["STOCK_SALE"] = "STOCK_SALE"
    form_extra: dict[str, Any] | None = None
    paid_on: date
    pool_id: DatabaseId | None = None
    customer_input: CustomerDraftInput | None = None
    delivery_form_extra: dict[str, object] | None = None
