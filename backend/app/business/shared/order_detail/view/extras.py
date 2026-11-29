"""订单详情扩展字段的过滤和历史名称展示。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from app.business.shared.delivery_fields import SELL_DELIVERY_FIELDS

from .schemas import DetailExtraOut

if TYPE_CHECKING:
    from .execution_schemas import AccountExecutionOrderOut

INTERNAL_EXTRA_KEYS = frozenset({
    "consignment_platforms",
    "consignment_platform_labels",
    "listed_at",
    "platform_unlisted_at",
    "platform_unlist_scope",
    "historical_sale_at",
})


def build_detail_extras(orders: list[AccountExecutionOrderOut]) -> list[DetailExtraOut]:
    result: list[DetailExtraOut] = []
    for order in orders:
        for field in order.extra_fields:
            key = str(field.get("key", ""))
            if key in SELL_DELIVERY_FIELDS or any(key == item or key.endswith(f"-{item}") for item in INTERNAL_EXTRA_KEYS): continue
            value = field.get("value")
            if value in (None, "") or not str(value).strip(): continue
            label = (order.option_label_snapshot or {}).get(key)
            if isinstance(value, str) and isinstance(label, str):
                value = label
            else:
                labels = field.get("value_labels") if isinstance(field.get("value_labels"), dict) else {}
                if isinstance(label, dict):
                    labels = {**labels, **label}
                if isinstance(value, str):
                    value = labels.get(value, value)
                elif isinstance(value, list):
                    value = "、".join(labels.get(item, item) if isinstance(item, str) else str(item) for item in value)
            result.append(DetailExtraOut(key=f"{order.order_no}-{key}", label=str(field.get("label", key)), value=str(value), section=str(field.get("section", "EXTRA"))))
    return result


