from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal

from typing import Any
from pydantic import BaseModel, ConfigDict, Field
from app.core.schemas import PageOut, RequestModel


class CounterpartyOptionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    counterparty_no: str
    display_name: str


class CounterpartyCreate(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    display_name: str = Field(min_length=1, max_length=128)
    type: str = Field(min_length=1, max_length=64)
    contact_name: str | None = None
    phone: str | None = None
    wechat: str | None = None
    qq: str | None = None
    source: str | None = Field(default=None, max_length=64)
    note: str | None = None
    extra_values: dict[str, Any] | None = None


class CounterpartyUpdate(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    display_name: str | None = Field(default=None, min_length=1, max_length=128)
    contact_name: str | None = None
    phone: str | None = None
    wechat: str | None = None
    qq: str | None = None
    source: str | None = None
    note: str | None = None
    extra_values: dict[str, Any] | None = None


class CounterpartyMergeRequest(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    target_counterparty_id: int = Field(gt=0, strict=True)
    reason: str = Field(min_length=1, max_length=500)


class CounterpartyOverviewOut(BaseModel):
    order_count: int
    active_order_count: int
    completed_order_count: int
    cumulative_profit: Decimal | None


class CounterpartyOrderOut(BaseModel):
    order_id: int
    order_no: str
    order_type: str
    status: str
    trade_date: date
    roles: list[str]
    profit: Decimal | None
    profit_recognized: bool = False


class CounterpartyOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    counterparty_no: str
    display_name: str
    type: str
    contact_name: str | None = None
    phone: str | None = None
    wechat: str | None = None
    qq: str | None = None
    source: str | None = None
    status: str
    merged_into_id: int | None = None
    merged_into_no: str | None = None
    note: str | None = None
    created_at: datetime
    created_by: str | None = None
    creator_display_name: str | None = None
    extra_values: dict[str, Any] = Field(default_factory=dict)
    overview: CounterpartyOverviewOut | None = None
    orders: list[CounterpartyOrderOut] = Field(default_factory=list)


class CounterpartyListOut(CounterpartyOut):
    cumulative_profit: Decimal | None


class CounterpartyPageOut(PageOut[CounterpartyListOut]):
    total_count: int
    month_count: int
    today_count: int
