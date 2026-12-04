from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Any
from pydantic import BaseModel, ConfigDict, Field
from app.core.schemas import RequestModel
from app.domain.enums import LeadType


class LeadCreate(RequestModel):
    customer_id: int = Field(gt=0)
    request_type: LeadType
    budget: Decimal | None = Field(default=None, ge=0)
    target: str = Field(min_length=1, max_length=2000)
    owner_id: int | None = Field(default=None, gt=0)
    note: str | None = Field(default=None, max_length=2000)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadUpdate(RequestModel):
    budget: Decimal | None = Field(default=None, ge=0)
    target: str | None = Field(default=None, min_length=1, max_length=2000)
    owner_id: int | None = Field(default=None, gt=0)
    note: str | None = Field(default=None, max_length=2000)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadConvert(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    order_no: str = Field(min_length=1, max_length=32)
    confirmed_order_no: str | None = Field(default=None, min_length=1, max_length=32)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadClose(RequestModel):
    reason: str = Field(min_length=1, max_length=500)
    extra_values: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class LeadOperationOperatorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    operation_key: str
    operator_user_ids: list[int]
    occurred_at: datetime


class LeadOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    lead_no: str
    customer_id: int
    customer_display_name: str
    request_type: str
    budget: Decimal | None = None
    target: str
    status: str
    owner_id: int | None = None
    converted_order_id: int | None = None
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
    total_count: int
    open_count: int


class LeadListOut(LeadOut):
    order_profit: Decimal | None = None
