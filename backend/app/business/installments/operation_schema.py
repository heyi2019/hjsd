from __future__ import annotations

from datetime import date
from decimal import Decimal
from typing import Any
from pydantic import Field, SerializerFunctionWrapHandler, model_serializer
from app.core.schemas import DatabaseId, RequestModel


class OperationOperatorsUpdateIn(RequestModel):
    operator_user_ids: list[int] = Field(min_length=1, max_length=30)


class PaymentIn(RequestModel):
    amount: Decimal
    paid_on: date
    period_no: int | None = None
    pool_id: DatabaseId | None = None
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class PendingPaymentLinkIn(RequestModel):
    pool_id: DatabaseId
    form_extra: dict[str, Any] | None = None


class EarlySettlementIn(RequestModel):
    paid_on: date
    pool_id: DatabaseId | None = None
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class DefaultIn(RequestModel):
    reason: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class CancelIn(RequestModel):
    cancelled_on: date
    reason: str | None = None
    refund_amount: Decimal | None = Field(default=None, ge=0, max_digits=18, decimal_places=2)
    refund_pool_id: int | None = Field(default=None, gt=0)
    # 表单字段配置体系（INVCANCEL 作用域）：自定义字段值落分期 form_extra。
    form_extra: dict[str, object] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class PendingCancellationCompleteIn(RequestModel):
    refund_amount: Decimal = Field(ge=0, max_digits=18, decimal_places=2)
    refund_pool_id: int | None = Field(default=None, gt=0)
    form_extra: dict[str, object] | None = None


class DispositionIn(RequestModel):
    occurred_on: date
    note: str = Field(min_length=1)
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class RecoverIn(DispositionIn):
    recovery_cost: Decimal = Field(ge=0, max_digits=18, decimal_places=2)


class ScheduleWaiveIn(RequestModel):
    amount: Decimal = Field(gt=0)
    waived_on: date
    reason: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class ScheduleExtendIn(RequestModel):
    new_due_on: date
    reason: str | None = None
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)


class DeliverIn(RequestModel):
    delivered_on: date
    note: str | None = Field(default=None, description="换绑说明")
    proof_files: list[str] | None = Field(default=None, min_length=1, max_length=3)
    bound_phone: str | None = Field(default=None, max_length=64)
    bound_phone_owner: str | None = Field(default=None, max_length=128)
    form_extra: dict[str, Any] | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)

    @model_serializer(mode="wrap")
    def serialize_delivery(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        # 旧版交付请求的幂等指纹没有附件字段。
        if self.proof_files is None:
            data.pop("proof_files", None)
        return data
