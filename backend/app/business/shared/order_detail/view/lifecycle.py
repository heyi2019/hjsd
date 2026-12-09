"""从订单及其事件计算售出、下架时间。"""
from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING

from .events import latest_operation
from .schemas import DetailLifecycleOut

if TYPE_CHECKING:
    from .execution_schemas import AccountExecutionOrderOut


def build_lifecycle(orders: list[AccountExecutionOrderOut]) -> DetailLifecycleOut:
    sell = max(
        (event for order in orders for event in order.events if event.id == order.latest_sale_event_id),
        key=lambda event: event.id,
        default=None,
    )
    unlisted = latest_operation(orders, "UNLIST")
    removed_times = [unlisted.occurred_at] if unlisted and unlisted.occurred_at else []
    system_removed_times = []
    for order in orders:
        value = order.extra_values.get("platform_unlisted_at")
        if order.status != "CANCELLED" or not isinstance(value, str):
            continue
        try:
            timestamp = datetime.fromisoformat(value)
        except ValueError:
            continue
        if timestamp.tzinfo is None:
            if order.order_type == "DG" and order.extra_values.get("platform_unlist_scope") == "SYSTEM":
                system_removed_times.append(timestamp)
            else:
                removed_times.append(timestamp)
    return DetailLifecycleOut(
        sold_at=sell.occurred_at if sell else None,
        removed_at=max(system_removed_times or removed_times, default=None),
    )
