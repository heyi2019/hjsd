"""催收跟进请求及履约结果。"""
from datetime import date, datetime
from decimal import Decimal
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, NaiveDatetime
from app.core.schemas import RequestModel


class FollowupIn(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    result: Literal["已联系", "未接通", "承诺还款", "拒绝还款"]
    note: str = Field(min_length=1, max_length=2000, pattern=r"^[^\x00]+$")
    promised_on: date | None = None
    promised_amount: Decimal | None = Field(default=None, gt=0, max_digits=18, decimal_places=2)
    next_at: NaiveDatetime | None = None
    previous_id: int | None = Field(gt=0)
    rescheduled_from: int | None = Field(default=None, gt=0)
    form_extra: dict | None = None


class FulfillmentOut(BaseModel):
    status: str
    paid: Decimal
    remaining: Decimal
    late: bool


class FollowupOut(BaseModel):
    is_mine: bool
    rescheduled_from: int | None = None
    fulfillment: FulfillmentOut | None = None
    id: int
    created_at: datetime
    employee: str
    result: str
    note: str
    promised_on: date | None
    promised_amount: Decimal | None
    next_at: datetime | None
    form_extra: dict | None = None
