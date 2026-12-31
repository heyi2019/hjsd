from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from pydantic import BaseModel, ConfigDict, Field, computed_field
from app.core.schemas import DatabaseId, PageOut, RequestModel
from app.finance.operation_schemas import DepositOperationOperatorOut


class ReconciliationCreate(RequestModel):
    pool_id: DatabaseId
    reconciled_on: date
    statement_balance: Decimal = Field(max_digits=18, decimal_places=2)
    adjust_balance: bool = Field(default=False, strict=True)
    expected_system_balance: Decimal = Field(max_digits=18, decimal_places=2)
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    unmatched_flow_ids: list[DatabaseId] = Field(default_factory=list)
    reason: str | None = None
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    # 录入时附的凭证图（data URL），挂到对账记录；对账校准不产生收支流水。
    proof_images: list[str] | None = None


class ReconciliationPreview(BaseModel):
    system_balance: Decimal


class CalibrationPreview(BaseModel):
    current_balance: Decimal
    projected_balance: Decimal
    statement_balance: Decimal


class CalibrationConfirm(RequestModel):
    current_balance: Decimal = Field(max_digits=18, decimal_places=2)
    projected_balance: Decimal = Field(max_digits=18, decimal_places=2)
    statement_balance: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class CalibrationCorrectionCreate(RequestModel):
    statement_balance: Decimal = Field(ge=0, max_digits=18, decimal_places=2)
    expected_correction_id: DatabaseId | None
    reason: str = Field(min_length=1, max_length=500)


class CalibrationCorrectionOut(BaseModel):
    id: int
    statement_balance: Decimal
    reason: str
    operator: str
    created_at: datetime


class ReconciliationResolve(RequestModel):
    reason: str
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    form_extra: dict[str, Any] | None = None


class BalanceSnapshotOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    pool_id: int
    snapshot_on: date
    balance: Decimal
    reconciliation_id: int
    created_at: datetime


class ReconciliationOut(BaseModel):
    registration_reason: str | None = None
    resolution_reason: str | None = None
    historical_reason: str | None = None
    model_config = ConfigDict(from_attributes=True)

    id: int
    pool_id: int
    reconciled_on: date
    account_label: str
    system_balance: Decimal
    statement_balance: Decimal
    adjust_balance: bool
    corrections: list[CalibrationCorrectionOut] = Field(default_factory=list)
    difference: Decimal
    status: str
    reason: str | None = None
    unmatched_flow_ids: list[int]
    resolved_by: str | None = None
    resolved_at: datetime | None = None
    note: str | None = None
    created_at: datetime
    operator: str
    form_extra: dict[str, Any] | None = None
    operation_operators: list[DepositOperationOperatorOut] = Field(default_factory=list)

    @computed_field
    @property
    def effective_balance(self) -> Decimal:
        return self.corrections[-1].statement_balance if self.corrections else self.statement_balance

    @computed_field
    @property
    def effective_difference(self) -> Decimal:
        return self.effective_balance - self.system_balance

    @computed_field
    @property
    def auto_matched(self) -> bool:
        """人工核销始终落处置时间；自动对平只登记创建动作。"""
        return self.status == "RESOLVED" and self.difference == 0 and self.resolved_at is None


class AccountCheck(BaseModel):
    pool_id: int
    pool_name: str
    opening: Decimal
    inflow: Decimal
    outflow: Decimal
    transfer_in: Decimal
    transfer_out: Decimal
    adjustment: Decimal
    calculated_balance: Decimal
    system_balance: Decimal
    difference: Decimal
    flow_count: int
    invalid_transfer_flows: list[str]
    matched: bool


class InternalCheck(BaseModel):
    start: date
    end: date
    as_of: date
    items: list[AccountCheck]


class ReconciliationAgeBucket(BaseModel):
    age: int
    count: int
    amount: Decimal


class ReconciliationPage(PageOut[ReconciliationOut]):
    aging: list[ReconciliationAgeBucket]
    open_difference: Decimal
    totals: dict[str, int]


class ProofFileOut(BaseModel):
    id: int
    file_name: str
    amounts: list[str]
    auxiliary: bool = False


class ProofCheckOut(BaseModel):
    flow_no: str
    amount: str
    occurred_on: date
    pool_id: int
    pool_name: str
    ledger_type: str
    order_id: int | None
    account_id: int | None
    order_no: str | None
    proof_files: list[ProofFileOut]
    proof_amount: str | None
    difference: str | None
    issues: list[str]
    version: str
    notified: bool
    reviewed_by: str | None
    scanned_at: datetime | None = None
    read_at: datetime | None = None
    reviewed_at: datetime | None
    reason: str | None


class ProofCountOut(BaseModel):
    total: int


class ProofChecksOut(ProofCountOut):
    items: list[ProofCheckOut]
