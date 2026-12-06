from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from pydantic import BaseModel, Field
from app.core.schemas import DatabaseId, RequestModel
from app.domain.enums import CashflowLedgerType


class CashflowOut(BaseModel):
    id: int
    flow_no: str
    pool_id: int
    occurred_on: date
    occurred_at: datetime
    ledger_type: str
    accounting_attribute: str
    category: str
    direction: str
    amount: Decimal
    source_type: str
    entry_source: str | None = None
    payroll_month: str | None = None
    payroll_user_id: int | None = None
    payroll_user_name: str | None = None
    source_id: str | None = None
    is_reversed: bool
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    order_id: int | None = None
    order_no: str | None = None
    source: str
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    operator: str
    operator_user_ids: list[int] | None = None


class StudioSummaryOut(BaseModel):
    """工作室收支面板：明细与即时入账汇总一次取回。"""

    items: list[CashflowOut]
    income: Decimal = Decimal("0")
    expense: Decimal = Decimal("0")
    net: Decimal = Decimal("0")
    count: int = Field(ge=0)


class CashflowListOut(BaseModel):
    """资金流水分页响应：返回本页明细与命中总数，便于前端判断是否还有更多。

    `total_in` / `total_out` 是按**同一套筛选条件**在服务端聚合的合计，不受 `limit`
    影响——前端不再对当页求和，流水超过上限也不会静默少算。
    """

    items: list[CashflowOut]
    total: int = Field(ge=0)
    total_in: Decimal = Decimal("0")
    total_out: Decimal = Decimal("0")


class CashflowTotalsOut(BaseModel):
    total_in: Decimal = Decimal("0")
    total_out: Decimal = Decimal("0")


class CashflowCreate(RequestModel):
    pool_id: DatabaseId
    occurred_on: date
    direction: str
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    ledger_type: str = CashflowLedgerType.BUSINESS.value
    accounting_attribute: str | None = None
    category: str
    amount: Decimal
    order_id: int | None = None
    note: str | None = None
    # 表单字段配置体系（STUDIOEXP 作用域）：自定义字段值落 Cashflow.form_extra。
    form_extra: dict[str, Any] | None = None


class CashflowUpdate(RequestModel):
    """工作室手工收支直接编辑，不进入审批态。"""

    pool_id: DatabaseId
    occurred_on: date
    direction: str
    ledger_type: Literal["STUDIO"] = "STUDIO"
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    accounting_attribute: str | None = None
    category: str
    amount: Decimal
    note: str | None = None
    form_extra: dict[str, Any] | None = None


class StudioCashflowDeleteExpected(RequestModel):
    pool_id: DatabaseId
    occurred_on: date
    direction: Literal["IN", "OUT"]
    amount: Decimal


class StudioCashflowDelete(RequestModel):
    expected: StudioCashflowDeleteExpected


class CashflowReverse(RequestModel):
    reversed_on: date
    reason: str
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    # 表单字段配置体系（STUDIOREV 作用域）：落冲销流水 form_extra。
    form_extra: dict[str, Any] | None = None


class OrderCashflowDetailSnapshot(RequestModel):
    pool_id: DatabaseId | None = None
    direction: str | None = None
    amount: Decimal
    created_at: datetime
    operator_user_ids: list[int]
    note: str


class OrderCashflowDetailUpdate(RequestModel):
    amount: Decimal
    created_at: datetime
    operator_user_ids: list[int] = Field(max_length=30)
    note: str | None = None
    expected: OrderCashflowDetailSnapshot


class OrderCashflowDetailDelete(RequestModel):
    expected: OrderCashflowDetailSnapshot


class OrderCashflowDetailOut(BaseModel):
    id: int
    pool_id: int
    flow_no: str
    kind: Literal["MANUAL", "REBATE", "OTHER"]
    category: str = "OTHER"
    rebate_id: int | None
    note: str
    direction: str
    amount: Decimal
    created_at: datetime
    operator_user_ids: list[int]
    operator: str
