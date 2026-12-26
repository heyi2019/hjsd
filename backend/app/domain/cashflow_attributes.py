"""订单事件核算属性映射（orders / finance / installments 共享的领域知识）。

原在 app/finance/attributes.py；2026-11-18 P0-A 归位到 domain 层：
orders 落账（orders/event_processing/events_funding.py）、installments 分期收款（installments/repayments/）
都需要查询该映射，而 domain 是双方都合法引用的最低层——
归位后消灭 orders -> finance 的反向依赖（backend/.importlinter 契约随之收紧）。
"""
from __future__ import annotations

import re

from app.domain.enums import AccountingAttribute, EventType, OrderType

COST_ATTRIBUTES_BY_ORDER_TYPE: dict[str, str] = {
    OrderType.HS.value: AccountingAttribute.SELF_DIRECT_COST.value,
    OrderType.TH.value: AccountingAttribute.TH_DIRECT_COST.value,
}

_ORDER_EVENT_ATTRIBUTES: dict[tuple[str, str], str] = {
    (OrderType.HS.value, EventType.BUY.value): COST_ATTRIBUTES_BY_ORDER_TYPE[OrderType.HS.value],
    (OrderType.HS.value, EventType.SELL.value): AccountingAttribute.SELF_REVENUE.value,
    (OrderType.HS.value, EventType.CANCEL.value): AccountingAttribute.REFUND.value,
    (OrderType.TH.value, EventType.BUY.value): COST_ATTRIBUTES_BY_ORDER_TYPE[OrderType.TH.value],
    (OrderType.TH.value, EventType.SELL.value): AccountingAttribute.TH_REVENUE.value,
    (OrderType.TH.value, EventType.CANCEL.value): AccountingAttribute.REFUND.value,
    (OrderType.DG.value, EventType.SELL.value): AccountingAttribute.DG_REVENUE.value,
    (OrderType.DG.value, EventType.CANCEL.value): AccountingAttribute.REFUND.value,
}


def normalize_cashflow_category(value: str) -> str:
    """字典编码保留小写；系统科目继续使用大写编码。"""
    value = value.strip()
    return value if re.fullmatch(r"[a-z][a-z0-9_]*_\d{2,}", value) else value.upper()


def accounting_attribute_for_order_event(
    order_type: str, event_type: str
) -> str:
    """返回订单事件对应的核算属性。"""
    try:
        attribute = _ORDER_EVENT_ATTRIBUTES[(order_type.upper(), event_type.upper())]
    except KeyError as exc:
        raise ValueError(
            f"未定义订单事件核算属性: {order_type}/{event_type}"
        ) from exc
    return attribute


__all__ = ["normalize_cashflow_category", "COST_ATTRIBUTES_BY_ORDER_TYPE", "accounting_attribute_for_order_event"]
