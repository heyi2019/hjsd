from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from pydantic import BaseModel, ConfigDict, Field, computed_field
from app.shared.orders.installment_amounts import remaining_receivable, total_receivable
from app.shared.orders.installment_overdue import COLLECTIBLE_STATUSES, installment_display_status


class InstallmentTotalsOut(BaseModel):
    """分期台合计：与列表同条件、服务端 Decimal 聚合，前端不再对当页求和。"""

    total_receivable: Decimal
    total_paid: Decimal
    total_remaining: Decimal
    total_count: int
    overdue_count: int


class OperationOperatorOut(BaseModel):
    """某个业务动作的操作人快照，供列表展开/详情编辑使用。"""

    model_config = ConfigDict(from_attributes=True)

    operation_key: str
    operator_user_ids: list[int]
    occurred_at: datetime
    period_no: int | None = None
    flow_no: str | None = None
    historical_summary: bool = False
    amount: Decimal | None = None
    direction: str | None = None
    pool_name: str | None = None
    note: str | None = None
    old_due_on: date | None = None
    new_due_on: date | None = None
    historical_action: bool = False


class ScheduleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    installment_id: int
    period_no: int
    due_on: date
    service_fee_rate: Decimal
    due_amount: Decimal
    received_amount: Decimal
    waived_amount: Decimal
    status: str
    display_status: str
    # 后端下发的期次可用动作（waive/extend）；前端只回显，不再按 status 判定
    available_actions: list[str] = Field(default_factory=list)


class DispositionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    installment_id: int
    account_id: int
    action: str
    occurred_on: date
    related_order_id: int | None = None
    note: str


class InstallmentCustomerOut(BaseModel):
    id: int
    name: str


class InstallmentOrderOut(BaseModel):
    """分期列表所需的订单事实，直接由后端从订单/库存/参与方表装配。"""

    id: int
    order_no: str
    order_type: str
    trade_date: date
    account_game_type: str | None = None
    account_game_account: str | None = None
    account_business_mode: str | None = None
    party_name: str | None = None
    party_customers: list[InstallmentCustomerOut] = Field(default_factory=list)
    bound_phone: str | None = None
    bound_phone_owner: str | None = None


class PendingPaymentOut(BaseModel):
    id: int
    amount: Decimal
    paid_on: date
    period_no: int | None
    scope: str = "INSTPAY"
    form_extra: dict[str, Any] | None = None


class PendingCancellationOut(BaseModel):
    id: int
    scope: str
    cancelled_on: date
    refund_amount: Decimal | None = None
    refund_pool_id: int | None = None
    form_extra: dict[str, Any] | None = None


class NextPaymentOut(BaseModel):
    period_no: int
    due_on: date
    remaining_amount: Decimal
    is_overdue: bool


class InstallmentOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    inst_no: str
    last_payment_pool_id: int | None = None
    order_id: int
    contract_type: str
    principal: Decimal
    down_payment: Decimal
    service_fee: Decimal
    periods: int
    per_period_service_fee: Decimal
    per_period: Decimal
    paid_amount: Decimal
    waived_amount: Decimal
    bad_debt_amount: Decimal
    final_period_adjustment: Decimal = Decimal("0")
    is_overdue: bool = False
    status: str
    operator: str | None = None
    delivered_on: date | None = None
    first_due_on: date | None = None
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    order: InstallmentOrderOut
    schedules: list[ScheduleOut] = Field(default_factory=list)
    dispositions: list[DispositionOut] = Field(default_factory=list)
    operation_operators: list[OperationOperatorOut] = Field(default_factory=list)
    pending_payments: list[PendingPaymentOut] = Field(default_factory=list)
    pending_cancellations: list[PendingCancellationOut] = Field(default_factory=list)
    settlement_pending_id: int | None = None
    # 后端下发的合约级可用动作（pay/deliver/recover/cancel/settle_early/default）；
    # 等价搬运自前端原状态判定，前端只回显，不再自行拼状态白名单
    available_actions: list[str] = Field(default_factory=list)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def display_status(self) -> str:
        return installment_display_status(self.status, is_overdue=self.is_overdue)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def next_payment(self) -> NextPaymentOut | None:
        if self.status not in COLLECTIBLE_STATUSES:
            return None
        ordered = sorted(self.schedules, key=lambda schedule: (schedule.due_on, schedule.period_no))
        for schedule in ordered:
            remaining = schedule.due_amount - schedule.received_amount - schedule.waived_amount
            if remaining > 0:
                return NextPaymentOut(
                    period_no=schedule.period_no, due_on=schedule.due_on,
                    remaining_amount=remaining, is_overdue=schedule.display_status == "OVERDUE",
                )
        return None

    @computed_field  # type: ignore[prop-decorator]
    @property
    def total_receivable(self) -> Decimal:
        """总应收（口径唯一来源，前端只读不再自行计算）。

        与 shared.orders.installment_amounts 同源（直接调用，不再复制公式）：
        首付 + 每期 × 期数 + 末期调整 − 减免。
        """
        return total_receivable(self)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def remaining_receivable(self) -> Decimal:
        """剩余应收 = 总应收 − 已收 − 坏账，且**不小于 0**。

        口径唯一来源在后端：前端原先自己相减，先收后减免时会出现负的「剩余」。
        已收 + 坏账超过总应收（减免把应收降到已收之下）时按 0 计，不显示负数。
        """
        return remaining_receivable(self)


class PaymentResult(BaseModel):
    installment: InstallmentOut
    schedule: ScheduleOut | None
    pending_payment_id: int | None = None


class InstallmentCancelResult(BaseModel):
    installment: InstallmentOut
    order_status: str
    account_status: str | None = None
    refund_amount: Decimal | None
    pending_cancellation_id: int | None = None


class MarkOverdueOut(BaseModel):
    marked: int
