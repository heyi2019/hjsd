"""订单导入预检与执行的响应契约。"""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class ImportRowOut(BaseModel):
    sheet: str
    row: int
    order_no: str
    edit_index: int | None = None
    values: dict[str, str] | None = None
    stock_no: str | None = None
    action: Literal["create", "update", "inventory", "skip", "error"]
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class ImportDetailErrorOut(BaseModel):
    sheet: str
    row: int | None = None
    message: str


class ImportEditableDetailOut(BaseModel):
    sheet: str
    row: int
    edit_index: int
    values: dict[str, str]


class ImportEditableEventOut(ImportEditableDetailOut):
    order_no: str
    event_no: str
    action: str
    amount: str


class ImportEditableFinanceOut(ImportEditableDetailOut):
    order_no: str
    number: str
    kind: str
    amount: str
    pool_code: str


class ImportPreviewOut(BaseModel):
    revision: str | None = None
    workbook_ref: str | None = None
    editable_cashflows: list[ImportEditableFinanceOut] | None = None
    editable_rebates: list[ImportEditableFinanceOut] | None = None
    editable_events: list[ImportEditableEventOut] | None = None
    editable_details: list[ImportEditableDetailOut] | None = None
    choices: dict[str, list[str]] | None = None
    numbering_token: str | None = None
    rows: list[ImportRowOut]
    available_sections: dict[str, int]
    selected_sections: list[Literal["details", "events", "cashflows", "rebates"]]
    detail_errors: list[ImportDetailErrorOut]


class ImportRenumberedCashflowOut(BaseModel):
    source: str
    current: str


class ImportResultOut(BaseModel):
    batch_id: int
    created: int
    updated: int
    skipped: int
    inventories_created: int
    events_created: int
    events_matched: int
    cashflows_created: int
    cashflows_matched: int
    cashflows_renumbered: list[ImportRenumberedCashflowOut]
    rebates_created: int
    rebates_updated: int
    rows: list[ImportRowOut]


class ImportHistoryOut(BaseModel):
    id: int
    file_name: str
    actor: str
    actor_display_name: str | None = None
    imported_at: datetime
    created: int
    updated: int
    skipped: int
    inventories_created: int
    status: Literal["imported", "reverted"]
    reversible: bool
    reason: str | None = None
