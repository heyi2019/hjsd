"""库存取消入库及下架的请求和响应模型。"""
from datetime import date, datetime
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, Field
from app.shared.forms.payment_proof import PaymentProofInput
from app.core.schemas import DatabaseId


class InventoryOffsaleIn(PaymentProofInput):
    model_config = ConfigDict(extra="forbid")

    reason: str = Field(min_length=1, max_length=500)
    occurred_on: date
    unlisted_at: datetime
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    form_extra: dict[str, object] | None = None
    amount: Decimal | None = Field(default=None, ge=0)
    pool_id: DatabaseId | None = None
    portion: str = "PRINCIPAL"
    offset_event_id: int | None = Field(default=None, gt=0)

class InventoryOffsaleOut(BaseModel):
    ok: bool


class InventoryRefundOption(BaseModel):
    """独立库存退款只提供本轮可退的买入标识、余额及金额归属。"""
    event_id: int
    amount: Decimal
    portion: str
