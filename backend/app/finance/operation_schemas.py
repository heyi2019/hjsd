from __future__ import annotations

from datetime import datetime
from pydantic import BaseModel, ConfigDict


class DepositOperationOperatorOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    operation_key: str
    operator_user_ids: list[int]
    occurred_at: datetime
