from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any, Literal
from pydantic import BaseModel, Field
from app.core.schemas import RequestModel
from app.business.orders.participant_schema import CustomerDraftInput


class ScheduleCreate(RequestModel):
    period_no: int = Field(ge=1)
    due_on: date
    service_fee_rate: Decimal = Decimal("0")


class SaleInstallmentPlanIn(RequestModel):
    sale_amount: Decimal = Field(ge=0)
    down_payment: Decimal = Field(default=Decimal("0"), ge=0)
    service_fee: Decimal = Field(default=Decimal("0"), ge=0)
    periods: int = Field(gt=0)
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
    order_id: int
    contract_type: str = Field(
        description="STOCK_SALE / PICKUP_SALE / CONSIGNMENT_SALE"
    )
    principal: Decimal = Decimal("0")
    down_payment: Decimal = Decimal("0")
    # 省略（null）时按 INSTALLMENT 规则的 service_fee_rate × 基数补算；传 0 视为「不收服务费」。
    service_fee: Decimal | None = None
    periods: int = Field(gt=0)
    per_period_service_fee: Decimal = Decimal("0")
    per_period: Decimal = Decimal("0")
    adjust_final_period: bool = False
    first_due_on: date
    note: str | None = None
    schedule: list[ScheduleCreate] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class StockSaleIn(InstallmentCreate):
    contract_type: Literal["STOCK_SALE"] = "STOCK_SALE"
    form_extra: dict[str, Any] | None = None
    paid_on: date
    pool_id: int | None = Field(default=None, gt=0, strict=True)
    customer_input: CustomerDraftInput | None = None
    delivery_form_extra: dict[str, object] | None = None
