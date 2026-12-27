"""全款售出的请求模型。"""
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field, model_serializer
from app.core.schemas import DatabaseId

from app.business.orders.participant_schema import CustomerDraftInput


class SaleProofInput(BaseModel):
    proof_images: list[str] | None = None
    business_proof_images: list[str] | None = Field(default=None, max_length=3)

    @model_serializer(mode="wrap")
    def serialize_sale(self, handler):
        data = handler(self)
        if not self.proof_images:
            data.pop("proof_images", None)  # 兼容旧请求的幂等指纹
        if not self.business_proof_images:
            data.pop("business_proof_images", None)
        return data


class StockSaleIn(SaleProofInput):
    model_config = ConfigDict(extra="forbid")

    amount: Decimal = Field(ge=0)
    occurred_on: date
    pool_id: DatabaseId
    operator_user_ids: list[DatabaseId] | None = Field(default=None, min_length=1, max_length=30)
    note: str | None = None
    bound_phone: str | None = Field(default=None, max_length=64)
    bound_phone_owner: str | None = Field(default=None, max_length=128)
    sale_amount: Decimal | None = Field(default=None, ge=0)
    customer_input: CustomerDraftInput | None = None
    delivery_form_extra: dict[str, object] | None = None
    form_extra: dict[str, object] | None = None
