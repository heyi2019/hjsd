"""settings.field_definitions.router_output：资金账户 / 业务类型的输出装配 helper。"""
from __future__ import annotations

from typing import Any

from app.settings.field_definitions import schemas
from app.domain.order_classification import classification_for_order_type


def _order_type_output(order_type: Any) -> schemas.OrderTypeOut:
    payload = schemas.OrderTypeOut.model_validate(order_type)
    classification = classification_for_order_type(order_type.code)
    if classification:
        payload.business_mode = classification["business_mode"]
        payload.business_type = classification["business_type"]
    return payload
