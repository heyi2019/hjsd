"""押金登记、后续操作及台账的请求与响应模型。"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, computed_field, model_serializer
from app.business.orders.participant_schema import CounterpartyIdentityInput, CustomerDraftInput, ParticipantResolution
from app.core.money import ZERO
from app.finance.write_revisions import deposit_revision
from app.core.schemas import DatabaseId, PageOut, RequestModel
from app.domain.enums import CashflowLedgerType
from app.finance.deposits._shared import deposit_available_actions
from app.finance.operation_schemas import DepositOperationOperatorOut
from app.shared.deposit_amounts import outstanding_deposit_amount


class DepositCounterpartyResolution(ParticipantResolution):
    action: Literal["USE", "NEW"]


class DepositCounterpartyInput(CounterpartyIdentityInput):
    type: str = Field(min_length=1, max_length=64)
    source: str | None = Field(default=None, max_length=64)
    extra_values: dict[str, Any] | None = None
    resolution: DepositCounterpartyResolution | None = None


class DepositCustomerInput(CustomerDraftInput):
    role: Literal["DEPOSIT"] = Field(default="DEPOSIT", exclude=True)
    source: str = Field(min_length=1, max_length=64)
    extra_values: dict[str, Any] | None = None
    resolution: DepositCounterpartyResolution | None = None


class DepositCreate(RequestModel):
    pool_id: DatabaseId
    amount: Decimal
    paid_on: date
    ledger_type: str = CashflowLedgerType.BUSINESS.value
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    counterparty_id: int | None = None
    customer_id: DatabaseId | None = None
    counterparty_input: DepositCounterpartyInput | None = None
    customer_input: DepositCustomerInput | None = None
    source_order_id: int | None = None
    expected_release_on: date | None = None
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    # 录入时附的凭证图（data URL），挂到押金派生流水；不进入幂等摘要。
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_deposit(self, handler):
        data = handler(self)
        data.pop("proof_images", None)
        # 仅选择已有档案的请求沿用升级前的幂等摘要。
        if self.counterparty_input is None:
            data.pop("counterparty_input", None)
        elif self.counterparty_input.source is None:
            data["counterparty_input"].pop("source", None)
        if self.customer_input is None:
            data.pop("customer_input", None)
        if "customer_id" not in self.model_fields_set:
            data.pop("customer_id", None)
        return data


class DepositUpdate(DepositCreate):
    """未发生释放/损失的押金允许整体修正，保持占用流水同步。"""
    expected_revision: str | None = None

    @model_serializer(mode="wrap")
    def serialize_deposit(self, handler):
        data = super().serialize_deposit(handler)
        # 编辑时缺省保留旧值，显式 null 才解除关联，两种请求不能共用回执。
        for field in ("source_order_id", "expected_release_on"):
            if field not in self.model_fields_set:
                data.pop(field, None)
        return data


class DepositCounterpartyLink(RequestModel):
    counterparty_id: DatabaseId


class DepositReturn(RequestModel):
    expected_revision: str | None = None
    amount: Decimal
    released_on: date
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    form_extra: dict[str, Any] | None = None
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_return(self, handler):
        data = handler(self)
        data.pop("proof_images", None)
        return data


class DepositLoss(RequestModel):
    expected_revision: str | None = None
    amount: Decimal
    lost_on: date
    category: str
    reason: str
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    form_extra: dict[str, Any] | None = None
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_loss(self, handler):
        data = handler(self)
        data.pop("proof_images", None)
        return data


class DepositActionOut(BaseModel):
    flow_no: str
    action: Literal["HOLD", "RETURN", "LOSS", "CANCEL"]
    occurred_on: date
    amount: Decimal
    operator_user_ids: list[int]
    operator: str
    form_extra: dict[str, Any] | None = None


class DepositOut(BaseModel):
    source_order_no: str | None = None
    held_as_of_today: Decimal | None = None
    @computed_field  # type: ignore[prop-decorator]
    @property
    def revision(self) -> str:
        return deposit_revision(self, self.operation_operators)

    model_config = ConfigDict(from_attributes=True)

    id: int
    pool_id: int
    ledger_type: str
    counterparty_id: int | None = None
    counterparty_name: str | None = None
    pool_name: str | None = None
    counterparty_no: str | None = None
    customer_id: int | None = None
    customer_no: str | None = None
    customer_name: str | None = None
    source_order_id: int | None = None
    paid_amount: Decimal
    returned_amount: Decimal
    lost_amount: Decimal
    status: str
    paid_on: date
    expected_release_on: date | None = None
    released_on: date | None = None
    lost_on: date | None = None
    note: str | None = None
    created_at: datetime
    operator: str
    form_extra: dict[str, Any] | None = None
    operation_operators: list[DepositOperationOperatorOut] = Field(default_factory=list)
    action_history: list[DepositActionOut] = Field(default_factory=list)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def available_actions(self) -> list[str]:
        return deposit_available_actions(self.status, self.paid_amount, self.returned_amount, self.lost_amount)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def remaining_amount(self) -> Decimal:
        """押金剩余 = 实收 − 已退 − 已损失，且不小于 0。

        前端原先在资金页表格与移动端卡片各写一遍这个减法，口径与夹底改由后端给。
        """
        return max(ZERO, outstanding_deposit_amount(self.paid_amount, self.returned_amount, self.lost_amount))


class DepositAgeBucket(BaseModel):
    age: int
    count: int
    held: Decimal


class DepositTotals(BaseModel):
    aging: list[DepositAgeBucket]
    matched_held: Decimal | None = None
    held: Decimal
    paid: Decimal
    returned: Decimal
    lost: Decimal


class DepositPage(PageOut[DepositOut]):
    totals: DepositTotals
