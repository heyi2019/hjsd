"""系统通知接口模型。"""
from __future__ import annotations

from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


class TodoCounts(BaseModel):
    sale: int = 0
    contract: int = 0
    funds: int = 0


class NotificationOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    completed_label: str | None = None
    allocated_order_id: int | None = None
    inventory_order_id: int | None = None
    deposit_ledger: str | None = None
    contract_no: str | None = None
    proof_order_id: int | None = None
    proof_account_id: int | None = None
    is_pinned: bool = False
    hide_after_read: bool = False
    notification_no: str
    recipient_user_id: int
    notification_type: str
    title: str
    message: str
    entity_type: str
    entity_id: str
    created_by: str
    creator_display_name: str | None = None
    read_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class NotificationInboxOut(BaseModel):
    items: list[NotificationOut]
    next_cursor: str | None


class ProfitNotificationDetailOut(BaseModel):
    notification_id: int
    order_no: str
    sale_amount: Decimal | None
    cost_amount: Decimal | None = None
    allocatable_profit: Decimal | None = None
    rule_configured: bool = True
    needs_adjustment: bool = False
    allocation_block_reason: str | None = None


class PendingProfitOrderOut(BaseModel):
    order_no: str | None
    order_id: int | None
    notification_id: int | None = None


NotificationCategory = Literal["latest", "todo", "sale", "inventory", "contract", "funds", "deposit"]


class NotificationReadRequest(BaseModel):
    ids: list[int] = Field(min_length=1, max_length=10)
    category: NotificationCategory


class NotificationReadOut(BaseModel):
    read_ids: list[int]
    read_at: datetime | None = None
    next_read_id: int | None = None


__all__ = ["NotificationOut"]


class NotificationManageRequest(BaseModel):
    action: Literal["pin", "unpin", "delete", "read"]
    ids: list[Annotated[int, Field(gt=0, strict=True)]] = Field(min_length=1, max_length=100)


class NotificationManageOut(BaseModel):
    ids: list[int]


class NotificationRevisionOut(BaseModel):
    revision: str
