"""订单详情扩展字段的过滤和历史名称展示。"""
from __future__ import annotations

from typing import TYPE_CHECKING

from app.business.shared.delivery_fields import SELL_DELIVERY_FIELDS

from .schemas import DetailExtraOut

if TYPE_CHECKING:
    from app.domain.trade_models.form_config import OrderFormField
    from .execution_schemas import AccountExecutionOrderOut

INTERNAL_EXTRA_KEYS = frozenset({
    "consignment_platforms",
    "consignment_platform_labels",
    "listed_at",
    "platform_unlisted_at",
    "platform_unlist_scope",
    "historical_sale_at",
})


def build_detail_extras(
    orders: list[AccountExecutionOrderOut], field_defs_by_type: dict[str, dict[str, OrderFormField]],
) -> list[DetailExtraOut]:
    result: list[DetailExtraOut] = []
    for order in orders:
        definitions = field_defs_by_type.get(order.order_type, {})
        for key, value in order.extra_values.items():
            if value in (None, "", []) or not str(value).strip():
                continue
            definition = definitions.get(key)
            if key in SELL_DELIVERY_FIELDS or any(key == item or key.endswith(f"-{item}") for item in INTERNAL_EXTRA_KEYS): continue
            label = (order.option_label_snapshot or {}).get(key)
            if isinstance(value, str) and isinstance(label, str):
                value = label
            else:
                labels = {item["value"]: item["label"] for item in (definition.options or [])
                          if isinstance(item, dict) and isinstance(item.get("value"), str)
                          and isinstance(item.get("label"), str)} if definition and definition.is_custom and definition.field_type in {"SELECT", "MULTI_SELECT"} else {}
                if isinstance(label, dict):
                    labels = {**labels, **label}
                if isinstance(value, str):
                    value = labels.get(value, value)
                elif isinstance(value, list):
                    value = "、".join(labels.get(item, item) if isinstance(item, str) else str(item) for item in value)
            result.append(DetailExtraOut(key=f"{order.order_no}-{key}", label=definition.label if definition else key, value=str(value), section=definition.section if definition else "EXTRA"))
    return result


