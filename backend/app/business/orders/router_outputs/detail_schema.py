from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field
from app.business.orders.event_processing import event_schema
from app.business.orders.router_outputs.output_schema import OrderOut
from app.settings.attachments.schemas import AttachmentOut


class OrderDetailOut(OrderOut):
    """订单详情：主字段 + 执行、资金、分期与审计摘要。"""

    events: list[event_schema.EventOut] = Field(default_factory=list)
    cashflows: list["OrderCashflowOut"] = Field(default_factory=list)
    rebates: list["OrderRebateOut"] = Field(default_factory=list)
    installment: "OrderInstallmentOut | None" = None
    installment_cancel_target: "OrderInstallmentCancelTarget | None" = None
    installment_cancel_block_reason: str | None = None
    installment_schedule: list["OrderScheduleOut"] = Field(default_factory=list)
    audit: list["OrderAuditOut"] = Field(default_factory=list)
    attachments: list[AttachmentOut] = Field(default_factory=list)


class OrderCashflowOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    created_at: datetime | None = None
    reversal_reason: str | None = None
    flow_no: str
    pool_id: int
    pool_name: str | None = None
    occurred_on: date
    category: str
    import_category: str | None = None
    direction: str
    amount: Decimal
    source_type: str
    source_id: str | None = None
    import_source_type: str | None = None
    import_source_id: str | None = None
    entry_source: str | None = None
    accounting_attribute: str | None = None
    pool_code: str | None = None
    note: str | None = None
    operator: str


class OrderRebateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    rebate_no: str
    rebate_type: str
    channel: str | None = None
    amount: Decimal
    collected_on: date
    collected_at: datetime | None = None
    rebate_status: str = "ACTIVE"
    pool_code: str | None = None
    note: str | None = None
    created_at: datetime
    operator: str


class OrderInstallmentCancelTarget(BaseModel):
    revision: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: int
    inst_no: str
    order_id: int
    paid_amount: Decimal


class OrderInstallmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    inst_no: str
    order_id: int
    contract_type: str
    principal: Decimal
    down_payment: Decimal
    service_fee: Decimal
    periods: int
    per_period_service_fee: Decimal
    per_period: Decimal
    paid_amount: Decimal
    waived_amount: Decimal
    bad_debt_amount: Decimal
    status: str
    delivered_on: date | None = None
    first_due_on: date | None = None
    note: str | None = None


class OrderScheduleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    installment_id: int
    period_no: int
    due_on: date
    due_amount: Decimal
    received_amount: Decimal
    waived_amount: Decimal
    status: str


class OrderAuditOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    action: str
    entity_type: str
    entity_id: str
    actor: str
    reason: str | None = None
    request_id: str | None = None
    occurred_at: datetime
