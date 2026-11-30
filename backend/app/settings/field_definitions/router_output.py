"""settings.field_definitions.router_output：资金账户 / 业务类型的输出装配 helper。"""
from __future__ import annotations

from typing import Any

from app.settings.field_definitions import schemas
from app.settings.field_definitions.classification import classification_for_order_type


def _order_type_output(order_type: Any) -> schemas.OrderTypeOut:
    payload = schemas.OrderTypeOut.model_validate(order_type)
    classification = classification_for_order_type(order_type.code)
    if classification:
        payload.business_mode = classification["business_mode"]
        payload.business_type = classification["business_type"]
        payload.value_added_service = classification["value_added_service"]
    return payload
