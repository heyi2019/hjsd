from __future__ import annotations

from datetime import date
from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field, model_serializer
from app.shared.forms.payment_proof import PaymentProofInput
from app.core.schemas import DatabaseId
from app.business.orders.account_snapshot_schema import OrderAccountSnapshot
from app.business.orders.participant_schema import CounterpartyDraftInput, CounterpartyRoleInput, CustomerDraftInput, CustomerRoleInput


class InitialPaymentBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount: Decimal = Field(ge=0, max_digits=18, decimal_places=2)
    occurred_on: date
    pool_id: DatabaseId
    note: str | None = None


class InitialBuyCreate(InitialPaymentBase):
    portion: str = "PRINCIPAL"


class InitialCostCreate(InitialPaymentBase, PaymentProofInput):
    flow_category: str | None = None


class OrderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    order_type: str = Field(min_length=2, max_length=10, description="HS / TH / DG")
    trade_date: date
    account_snapshot: OrderAccountSnapshot | None = None
    proof_images: list[str] | None = None
    business_proof_images: list[str] | None = Field(default=None, max_length=3)
    account_id: int | None = None
    # 建单判重：同一游戏账号+游戏类型已有「已售出」记录时，后端返回
    # REPURCHASE_CONFIRM_REQUIRED；用户确认复购回流后带此标记重提即放行。
    # 已有「未售出」记录则无条件拒绝（INVENTORY_ACCOUNT_IN_STOCK），该标记不生效。
    confirm_repurchase: bool = Field(
        default=False, description="确认复购回流：仅对已售出的历史同账号生效"
    )
    owner_id: int | None = None
    note: str | None = None
    # 建单表单自定义字段值（由 OrderFormField 配置驱动），独立存储于订单 form_extra。
    form_extra: dict[str, object] | None = None
    customer_roles: list[CustomerRoleInput] = Field(default_factory=list)
    counterparty_roles: list[CounterpartyRoleInput] = Field(default_factory=list)
    # 无客户档案时仍保留原始备注用于条件校验。旧请求省略此项以保持幂等摘要。
    customer_note: str | None = None
    customer_input: CustomerDraftInput | None = None
    counterparty_input: CounterpartyDraftInput | None = None
    initial_buy: InitialBuyCreate | None = None
    initial_costs: list[InitialCostCreate] = Field(default_factory=list)

    @model_serializer(mode="wrap")
    def serialize_create(self, handler):
        data = handler(self)
        if not self.proof_images:
            data.pop("proof_images", None)
        if not self.business_proof_images:
            data.pop("business_proof_images", None)
        if self.customer_note is None:
            data.pop("customer_note", None)
        return data


class OrderCancelIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=500)
    # 表单字段配置体系（ORDERCANC 作用域）：合并进订单 form_extra。
    form_extra: dict[str, object] | None = None
