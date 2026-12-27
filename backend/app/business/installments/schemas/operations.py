from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any
from pydantic import Field, model_validator, SerializerFunctionWrapHandler, model_serializer
from app.core.schemas import DatabaseId, RequestModel


class OperationOperatorsUpdateIn(RequestModel):
    expected_operator_user_ids: list[DatabaseId] | None = Field(default=None, max_length=30)
    operator_user_ids: list[DatabaseId] = Field(min_length=1, max_length=30)


class InstallmentProofIn(RequestModel):
    proof_images: list[str] | None = Field(default=None, max_length=3)

    @model_serializer(mode="wrap")
    def serialize_with_proof(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        if not self.proof_images:
            data.pop("proof_images", None)  # 保留无凭证的历史幂等指纹。
        return data


class PaymentIn(InstallmentProofIn):
    expected_revision: str | None = Field(default=None, max_length=64)
    amount: Decimal
    paid_on: date
    period_no: int | None = Field(default=None, ge=0, le=2147483647, strict=True)
    pool_id: DatabaseId
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class EarlySettlementIn(InstallmentProofIn):
    expected_revision: str | None = Field(default=None, max_length=64)
    paid_on: date
    pool_id: DatabaseId | None = None
    confirm_recovery: bool = Field(default=False, strict=True)
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


    @model_validator(mode="after")
    def check_payment_pool(self):
        if self.confirm_recovery and self.pool_id is not None:
            raise ValueError("确认追偿结清不涉及收款，不能提交 pool_id")
        if not self.confirm_recovery and self.pool_id is None:
            raise ValueError("提前结清必须指定 pool_id")
        return self


class DefaultIn(RequestModel):
    expected_revision: str | None = Field(default=None, max_length=64)
    reason: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class CancelIn(InstallmentProofIn):
    expected_revision: str | None = Field(default=None, max_length=64)
    cancelled_on: date
    reason: str | None = None
    refund_amount: Decimal = Field(ge=0, max_digits=18, decimal_places=2)
    refund_pool_id: DatabaseId | None = None
    # 表单字段配置体系（INVCANCEL 作用域）：自定义字段值落分期 form_extra。
    form_extra: dict[str, object] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class DispositionIn(RequestModel):
    occurred_on: date
    note: str = Field(min_length=1)
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class RecoverIn(DispositionIn):
    expected_revision: str | None = Field(default=None, max_length=64)
    recovery_cost: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class ScheduleWaiveIn(RequestModel):
    expected_revision: str | None = Field(default=None, max_length=64)
    amount: Decimal = Field(gt=0)
    waived_on: date
    reason: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class ScheduleExtendIn(RequestModel):
    expected_revision: str | None = Field(default=None, max_length=64)
    new_due_on: date
    reason: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)


class DeliverIn(RequestModel):
    expected_revision: str | None = Field(default=None, max_length=64)
    delivered_on: date
    note: str | None = Field(default=None, description="换绑说明")
    proof_files: list[str] | None = Field(default=None, min_length=1, max_length=3)
    bound_phone: str | None = Field(default=None, max_length=64)
    bound_phone_owner: str | None = Field(default=None, max_length=128)
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)

    @model_serializer(mode="wrap")
    def serialize_delivery(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        # 旧版交付请求的幂等指纹没有附件字段。
        if self.proof_files is None:
            data.pop("proof_files", None)
        if self.expected_revision is None:
            data.pop("expected_revision", None)
        return data
