"""订单详情接口的响应契约。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, Field

from app.business.inventory.schemas import AccountOut
from .schemas import OrderDetailViewOut


class ExecutionCashflowOut(BaseModel):
    source_type: str = Field(default="", exclude=True)
    flow_no: str
    pool_id: int | None = None
    pool_name: str | None = None
    occurred_on: date
    occurred_at: datetime
    direction: str
    category: str
    amount: Decimal
    note: str | None = None
    operator: str
    operator_user_ids: list[int] | None = None


class ExecutionEventOut(BaseModel):
    can_edit_funding: bool = False
    id: int
    event_no: str
    event_type: str
    operation_type: str | None = None
    rebate_type: str | None = None
    amount: Decimal
    cancellable_amount: Decimal = Decimal("0")
    occurred_on: date
    occurred_at: datetime
    created_at: datetime
    posted_at: datetime | None = None
    pool_id: int | None = None
    offset_event_id: int | None = None
    portion: str
    delivery_direction: str | None = None
    is_posted: bool
    reason: str | None = None
    note: str | None = None
    form_extra: dict[str, object] = Field(default_factory=dict)
    cashflows: list[ExecutionCashflowOut] = Field(default_factory=list)
    operator: str
    operator_user_ids: list[int] | None = None


class ExecutionCounterpartyOut(BaseModel):
    id: int
    display_name: str
    role: str


class ExecutionCustomerOut(BaseModel):
    id: int
    display_name: str
    role: str


class ExecutionRebateOut(BaseModel):
    id: int
    rebate_no: str
    rebate_type: str
    channel: str | None = None
    amount: Decimal
    collected_on: date
    collected_at: datetime


class ActiveConsignmentOut(BaseModel):
    event_id: int
    platform: str
    platform_label: str | None = None
    price: object | None = None
    listed_at: datetime


class ActionListingEventOut(BaseModel):
    id: int
    operator: str


class ActionOrderOut(BaseModel):
    order_id: int
    order_no: str
    order_type: str
    status: str
    active_consignments: list[ActiveConsignmentOut] = Field(default_factory=list)
    events: list[ActionListingEventOut] = Field(default_factory=list)


class OrderExecutionActionOut(BaseModel):
    account: AccountOut | None = None
    orders: list[ActionOrderOut]


class AccountExecutionOrderOut(BaseModel):
    can_shift_dates: bool = False
    order_id: int
    order_no: str
    order_type: str
    game_type_snapshot: str | None = None
    channel_region_snapshot: str | None = None
    game_type_label: str | None = None
    channel_region_label: str | None = None
    trade_date: date
    created_at: datetime
    occurred_at: datetime | None = None
    status: str
    note: str | None = None
    option_label_snapshot: dict[str, str | dict[str, str]] | None = None
    extra_values: dict[str, object] = Field(default_factory=dict)
    cashflows: list[ExecutionCashflowOut] = Field(default_factory=list)
    customers: list[ExecutionCustomerOut] = Field(default_factory=list)
    counterparties: list[ExecutionCounterpartyOut] = Field(default_factory=list)
    rebates: list[ExecutionRebateOut] = Field(default_factory=list)
    events: list[ExecutionEventOut]
    latest_sale_event_id: int | None = None
    active_consignments: list[ActiveConsignmentOut] = Field(default_factory=list)
    operator: str
    operator_user_ids: list[int] | None = None


class AccountAuditOut(BaseModel):
    id: int
    action: str
    entity_type: str
    entity_id: str
    actor: str
    reason: str | None = None
    occurred_at: datetime


class ExecutionFinanceSummaryOut(BaseModel):
    cashflow_income: Decimal
    rebate_income: Decimal
    recovery_income: Decimal = Decimal("0")
    total_income: Decimal
    total_expense: Decimal
    net_amount: Decimal


class AccountExecutionDetailOut(BaseModel):
    account: AccountOut
    image_previews: bool = False
    image_versions: dict[str, list[str]] = Field(default_factory=dict)
    orders: list[AccountExecutionOrderOut]
    finance_summary: ExecutionFinanceSummaryOut | None
    detail_view: OrderDetailViewOut
    audit: list[AccountAuditOut] = Field(default_factory=list)
