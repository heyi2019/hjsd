from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from pydantic import BaseModel, Field, model_serializer
from app.core.schemas import DatabaseId, RequestModel
from app.finance.cashflow.cashflow_schemas import CashflowOut
from app.finance.operation_schemas import DepositOperationOperatorOut


class TransferCreate(RequestModel):
    source_pool_id: DatabaseId
    target_pool_id: DatabaseId
    amount: Decimal
    occurred_on: date
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    # 录入时附的凭证图（data URL），复制到划转派生的两条流水；不进入幂等摘要。
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_transfer(self, handler):
        data = handler(self)
        data.pop("proof_images", None)
        return data


class TransferRepair(RequestModel):
    counterpart_pool_id: DatabaseId
    included_in_count: bool | None = Field(default=None, strict=True)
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
