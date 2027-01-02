"""工资项目、期次、结算与发放的接口模型。"""
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field

from app.shared.forms.payment_proof import PaymentProofInput


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    kind: str


class ItemIn(BaseModel):
    recognized_on: date | None = None
    project_id: int
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    note: str | None = None


class ItemOut(BaseModel):
    id: int


class ProjectEdit(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    active: bool


class SettlementIn(BaseModel):
    expected_revision: str | None = None


class PaymentIn(SettlementIn, PaymentProofInput):
    pool_id: int
    occurred_on: date
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    note: str | None = None


class PaymentOut(BaseModel):
    id: int
    cashflow_id: int
    remaining: str


class SettingsIn(BaseModel):
    payday: int = Field(ge=1, le=31)


class SettingsOut(BaseModel):
    payday: int | None


class ProjectOut(BaseModel):
    id: int
    name: str
    kind: str
    active: bool | None = None


class PayrollRowOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    user_id: int
    user_name: str
    result: str
    payable: str


class PayrollSummaryOut(BaseModel):
    payable: Decimal
    paid: Decimal
    remaining: Decimal
    payday: int | None
    is_historical: bool
    payment_due: bool


class BatchRangeOut(BaseModel):
    start: date
    end: date


class BatchOut(BatchRangeOut):
    key: date


class BatchPreviewOut(BatchRangeOut):
    revision: str
    items: list[PayrollRowOut]
    total: str


class BatchIn(BaseModel):
    start: date
    end: date
    revision: str = Field(min_length=1)


class PayrollMonthOut(BaseModel):
    batch_confirmed: bool = False
    accounting_start: str | None = None
    month: str
    period_start: str
    period_end: str
    summary: PayrollSummaryOut
    items: list[PayrollRowOut]
    unidentified_pending_orders: list[dict]


class PeriodOut(BaseModel):
    start: str
    end: str
    salary: PayrollMonthOut | None = None
    projects: list[ProjectOut] | None = None
