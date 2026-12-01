from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from pydantic import BaseModel, Field
from app.core.schemas import RequestModel
from app.finance.cashflow_schemas import CashflowOut
from app.finance.operation_schemas import DepositOperationOperatorOut


class TransferCreate(RequestModel):
    source_pool_id: int = Field(gt=0, strict=True)
    target_pool_id: int = Field(gt=0, strict=True)
    amount: Decimal
    occurred_on: date
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    note: str | None = None
    form_extra: dict[str, Any] | None = None


class TransferRepair(RequestModel):
    counterpart_pool_id: int = Field(gt=0, strict=True)
    reason: str
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class TransferOut(BaseModel):
    transfer_id: str
    source_pool_id: int
    target_pool_id: int
    amount: Decimal
    occurred_on: date
    created_at: datetime
    operator: str
    cashflows: list[CashflowOut]
    operation_operators: list[DepositOperationOperatorOut] = Field(default_factory=list)
