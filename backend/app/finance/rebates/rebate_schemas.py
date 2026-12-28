from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any
from pydantic import computed_field, BaseModel, ConfigDict, Field, model_serializer
from app.finance.write_revisions import rebate_revision
from app.core.schemas import DatabaseId, RequestModel


class RebateCreate(RequestModel):
    pool_id: DatabaseId
    source_order_id: int
    rebate_type: str = Field(description="BUY 买号返点 / SELL 卖号返点")
    amount: Decimal
    collected_on: date
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    channel: str | None = None
    note: str | None = None
    form_extra: dict[str, Any] | None = None
    # 录入时附的凭证图（data URL），挂到返点派生的收入流水；不进入幂等摘要。
    proof_images: list[str] | None = None

    @model_serializer(mode="wrap")
    def serialize_rebate(self, handler):
        data = handler(self)
        data.pop("proof_images", None)
        return data


class RebateUpdate(RequestModel):
    expected_revision: str | None = None
    amount: Decimal | None = None
    collected_on: date | None = None
    collected_at: datetime | None = None
    note: str | None = None
    operator_user_ids: list[int] | None = Field(default=None, min_length=1, max_length=30)
    form_extra: dict[str, Any] | None = None


class RebateOut(BaseModel):
    @computed_field  # type: ignore[prop-decorator]
    @property
    def revision(self) -> str:
        return rebate_revision(self, self.collected_at)

    model_config = ConfigDict(from_attributes=True)

    id: int
    rebate_no: str
    flow_no: str | None = None
    source_order_id: int
    rebate_type: str
    channel: str | None = None
    amount: Decimal
    collected_on: date
    collected_at: datetime
    note: str | None = None
    created_at: datetime
    operator: str
    operator_user_ids: list[int] | None = None
    form_extra: dict[str, Any] | None = None
