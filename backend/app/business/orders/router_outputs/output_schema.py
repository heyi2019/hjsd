from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field

from app.core.schemas import PageOut


class OrderBaseOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    order_no: str
    order_type: str
    business_mode: str | None = None
    business_type: str | None = None
    value_added_service: str | None = None
    trade_date: date
    profit_rule_id: int | None = None
    profit_rule: Literal["profit_allocation_rule_01", "profit_allocation_rule_02"] | None = None
    account_snapshot: dict | None = None
    option_label_snapshot: dict[str, str | dict[str, str]] | None = None
    account_id: int | None = None
    status: str
    owner_id: int | None = None
    note: str | None = None
    created_at: datetime


class OrderOut(OrderBaseOut):
    form_extra: dict[str, object] | None = None


class OrderListCustomer(BaseModel):
    id: int
    name: str
    role: str


class OrderListOut(OrderBaseOut):
    """工作台列表摘要：主订单之外只带列表需要的可读业务信息。"""

    extra_values: dict[str, object] = Field(default_factory=dict)
    account_game_type: str | None = None
    account_game_type_label: str | None = None
    stock_no: str | None = None
    account_game_account: str | None = None
    account_channel_region: str | None = None
    account_channel_region_label: str | None = None
    account_business_mode: str | None = None
    account_platform: str | None = None
    account_status: str | None = None
    customers: list[OrderListCustomer] = Field(default_factory=list)
    counterparties: list[OrderListCustomer] = Field(default_factory=list)
    supplier_linked: bool | None = None
    supplier_name: str | None = None
    party_name: str | None = None
    party_type: Literal["customer", "counterparty"] | None = None
    party_role: str | None = None
    party_source: str | None = None
    party_source_label: str | None = None
    party_created_by: str | None = None
    party_created_at: datetime | None = None
    inventory_entry_at: datetime | None = None
    inventory_operator: str | None = None
    business_operator: str | None = None
    sale_at: datetime | None = None
    outbound_at: datetime | None = None
    sale_operator: str | None = None
    in_hand_time: str | None = None
    sale_amount: Decimal | None = None
    cost_amount: Decimal | None = None
    profit_base: Decimal | None = None
    cancellation_profit_date: date | None = None
    system_offsale_profit_date: date | None = None
    consignment_profit_recognition_date: date | None = None
    last_event_type: str | None = None
    last_event_amount: Decimal | None = None
    last_event_on: date | None = None
    installment_principal: Decimal | None = None
    installment_paid: Decimal | None = None
    installment_periods: int | None = None
    installment_status: str | None = None
    installment_cancel_block_reason: str | None = None
    installment_display_status: str | None = None
    allocation_status: Literal["pending", "allocated"] | None = None
    profit_allocation_allowed: bool = False
    profit_allocation_block_reason: str | None = None


class OrderLedgerSummaryOut(BaseModel):
    """Filtered order-ledger totals aggregated by the backend."""

    model_config = ConfigDict(extra="forbid")

    total_count: int
    in_progress_count: int
    completed_count: int
    cancelled_count: int
    type_total: int
    status_counts: dict[str, int] = Field(default_factory=dict)
    type_counts: dict[str, int] = Field(default_factory=dict)
    game_types: list[str] = Field(default_factory=list)


class OrderLedgerPageOut(PageOut[OrderListOut]):
    summary: OrderLedgerSummaryOut
