from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from pydantic import computed_field, BaseModel, Field, model_serializer
from app.finance.write_revisions import studio_revision
from app.core.schemas import DatabaseId, RequestModel
from app.domain.enums import CashflowLedgerType


class WithdrawalLimitsOut(BaseModel):
    available: Decimal
    unwithdrawn_profit: Decimal
    max_amount: Decimal


class TransferPeer(BaseModel):
    flow_no: str
    pool_id: int
    pool_name: str
    amount: Decimal
    direction: str


class CashflowProof(BaseModel):
    id: int
    file_name: str


class CashflowOut(BaseModel):
    transfer_peer: TransferPeer | None = None
    transfer_pair_issue: Literal["amount", "date", "deleted"] | None = None
    transfer_pair_state: Literal["paired", "missing", "restricted", "ambiguous"] | None = None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def revision(self) -> str:
        return studio_revision(self)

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
    proof_issues: list[str] | None = None
    can_edit_proof: bool = False
    has_proof: bool | None = None
    proof_files: list[CashflowProof] | None = None
    is_reclassification: bool = False
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    order_id: int | None = None
    order_no: str | None = None
    source: str
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    operator: str
    operator_user_ids: list[int] | None = None


class StudioPeriodOut(BaseModel):
    from_date: date
    to_date: date


class StudioCategoryAmounts(BaseModel):
    category: str
    direction: Literal["IN", "OUT"]
    current: Decimal
    previous: Decimal
    change: Decimal


class StudioComparisonOut(BaseModel):
    current: StudioPeriodOut
    previous: StudioPeriodOut
    items: list[StudioCategoryAmounts]


class StudioSummaryOut(BaseModel):
    """工作室收支面板：明细与即时入账汇总一次取回。"""

    items: list[CashflowOut]
    income: Decimal = Decimal("0")
    expense: Decimal = Decimal("0")
    net: Decimal = Decimal("0")
    count: int = Field(ge=0)
    count_in: int = Field(ge=0)
    count_out: int = Field(ge=0)


class CashflowListOut(BaseModel):
    """资金流水分页响应：返回本页明细与命中总数，便于前端判断是否还有更多。

    分方向的金额和笔数均按同一套筛选条件聚合，不受分页影响。
    """

    items: list[CashflowOut]
    total: int = Field(ge=0)
    count_in: int = Field(ge=0)
    count_out: int = Field(ge=0)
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
    # 录入时附的凭证图（data URL），随流水同事务写入附件；不进入幂等摘要。
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_cashflow(self, handler):
        data = handler(self)
        data.pop("proof_images", None)
        return data


class CashflowUpdate(RequestModel):
    """工作室手工收支直接编辑，不进入审批态。"""
    expected_revision: str | None = None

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
    expected_revision: str = Field(min_length=1)
    expected: StudioCashflowDeleteExpected


class OrderCashflowDetailSnapshot(RequestModel):
    pool_id: DatabaseId | None = None
    direction: str | None = None
    amount: Decimal
    created_at: datetime
    operator_user_ids: list[int]
    note: str


class OrderCashflowDetailUpdate(RequestModel):
    pool_id: DatabaseId | None = None
    amount: Decimal
    created_at: datetime
    operator_user_ids: list[int] = Field(max_length=30)
    note: str | None = None
    expected: OrderCashflowDetailSnapshot


class OrderCashflowDetailOut(BaseModel):
    id: int
    pool_id: int
    pool_name: str
    flow_no: str
    amount_only: bool = False
    can_edit_proof: bool = False
    editable_details: bool = False
    kind: Literal["MANUAL", "REBATE", "OTHER"]
    category: str = "OTHER"
    rebate_id: int | None
    note: str
    direction: str
    amount: Decimal
    created_at: datetime
    operator_user_ids: list[int]
    operator: str


class OrderCashflowSummaryOut(CashflowTotalsOut):
    count_in: int
    count_out: int


class OrderCashflowDetailsOut(BaseModel):
    items: list[OrderCashflowDetailOut]
    summary: OrderCashflowSummaryOut
