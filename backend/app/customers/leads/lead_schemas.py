from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from app.core.write_revision import write_revision
from pydantic import computed_field, BaseModel, ConfigDict, Field
from app.core.schemas import RequestModel


class LeadCustomerInput(RequestModel):
    display_name: str = Field(min_length=1, max_length=128)
    source: str = Field(min_length=1, max_length=64)


class LeadCreate(RequestModel):
    customer_id: int | None = Field(default=None, gt=0)
    followup_user_id: int | None = Field(default=None, gt=0)
    next_followup_date: date | None = None
    customer_input: LeadCustomerInput | None = None
    request_type: str | None = Field(default=None, min_length=1, max_length=32)
    budget: Decimal | None = Field(default=None, ge=0)
    target: str | None = Field(default=None, min_length=1, max_length=2000)
    owner_id: int | None = Field(default=None, gt=0)
    note: str | None = Field(default=None, max_length=2000)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadConversionUpdate(RequestModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    order_no: str = Field(min_length=1, max_length=32)
    expected_order_id: int = Field(gt=0)
    confirmed_order_no: str | None = Field(default=None, min_length=1, max_length=32)
    confirmed_customer_id: int | None = Field(default=None, gt=0)
    confirmed_customer_input: LeadCustomerInput | None = None


class LeadUpdate(RequestModel):
    correction_reason: str | None = Field(default=None, max_length=500)
    expected_revision: str = Field(min_length=1)
    customer_id: int | None = Field(default=None, gt=0)
    followup_user_id: int | None = Field(default=None, gt=0)
    next_followup_date: date | None = None
    customer_input: LeadCustomerInput | None = None
    conversion: LeadConversionUpdate | None = None
    request_type: str | None = Field(default=None, min_length=1, max_length=32)
    budget: Decimal | None = Field(default=None, ge=0)
    target: str | None = Field(default=None, min_length=1, max_length=2000)
    owner_id: int | None = Field(default=None, gt=0)
    note: str | None = Field(default=None, max_length=2000)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadConvert(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    expected_revision: str = Field(min_length=1)
    order_no: str | None = Field(default=None, max_length=32)
    confirmed_order_no: str | None = Field(default=None, min_length=1, max_length=32)
    confirmed_customer_id: int | None = Field(default=None, gt=0)
    customer_id: int | None = Field(default=None, gt=0)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadClaim(RequestModel):
    expected_revision: str = Field(min_length=1)


class LeadClose(RequestModel):
    expected_revision: str = Field(min_length=1)
    reason: str | None = Field(default=None, max_length=500)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadOperationOperatorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    operation_key: str
    operator_user_ids: list[int]
    occurred_at: datetime


class LeadOut(BaseModel):
    @computed_field  # type: ignore[prop-decorator]
    @property
    def revision(self) -> str:
        return write_revision(self.id, self.customer_id, self.request_type, self.budget, self.target, self.status,
                              self.owner_id, self.revision_order_id or self.converted_order_id, self.followup_user_id, self.next_followup_date,
                              self.pending_conversion, self.closed_reason, self.note,
                              self.extra_values, self.operation_operators, self.last_followup_id)

    model_config = ConfigDict(from_attributes=True)

    id: int
    lead_no: str
    last_followup_id: int | None = Field(default=None, exclude=True)
    customer_id: int | None
    followup_user_id: int | None = None
    followup_user_name: str | None = None
    next_followup_date: date | None = None
    customer_display_name: str
    request_type: str | None
    budget: Decimal | None = None
    target: str | None
    status: str
    owner_id: int | None = None
    revision_order_id: int | None = Field(default=None, exclude=True)
    customer_disabled: bool = False
    can_correct_customer: bool = False
    pending_order_hidden: bool = False
    converted_order_id: int | None = None
    converted_order_no: str | None = None
    converted_order_cancelled: bool | None = None
    pending_conversion: bool = False
    closed_reason: str | None = None
    note: str | None = None
    created_at: datetime
    updated_at: datetime
    created_by: str
    creator_display_name: str | None = None
    updated_by: str
    extra_values: dict[str, Any] = Field(default_factory=dict)
    operation_operators: list[LeadOperationOperatorOut] = Field(default_factory=list)


class LeadSummaryOut(BaseModel):
    today_count: int | None = None
    overdue_count: int | None = None
    total_count: int
    open_count: int


class LeadListOut(LeadOut):
    overdue_days: int = 0
    order_profit: Decimal | None = None


class LeadFollowupOut(BaseModel):
    id: int
    lead_id: int
    source_customer_no: str | None = None
    created_by: str
    created_at: str
    note: str
    next_followup_date: date | None
