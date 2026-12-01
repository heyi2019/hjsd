"""全款售出的请求模型。"""
from datetime import date
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field
from app.core.schemas import DatabaseId

from app.business.orders.participant_schema import CustomerDraftInput


class StockSaleIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    amount: Decimal = Field(ge=0)
    occurred_on: date
    pool_id: DatabaseId | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    note: str | None = None
    bound_phone: str | None = Field(default=None, max_length=64)
    bound_phone_owner: str | None = Field(default=None, max_length=128)
    sale_amount: Decimal | None = Field(default=None, ge=0)
    customer_input: CustomerDraftInput | None = None
    delivery_form_extra: dict[str, object] | None = None
    form_extra: dict[str, object] | None = None
