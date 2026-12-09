"""保护代挂系统下架的范围和利润核算时间。"""
from collections.abc import Mapping
from typing import Any

from app.core.errors import Validation
from app.domain.enums import CONSIGNMENT_ORDER_TYPE
from app.domain.trade_models.order import Order

SYSTEM_OFFSALE_METADATA_KEYS = frozenset({"platform_unlisted_at", "platform_unlist_scope"})


def validate_system_offsale_metadata_edit(order: Order, values: Mapping[str, Any]) -> None:
    """普通订单字段更新不能绕过系统下架及其时间联动。"""
    if order.order_type == CONSIGNMENT_ORDER_TYPE and any(
        key in values and values[key] != (order.form_extra or {}).get(key)
        for key in SYSTEM_OFFSALE_METADATA_KEYS
    ):
        raise Validation("本系统下架范围和时间请通过下架操作或下架记录修改")
