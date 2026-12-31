"""入库、售出表单与订单事件共用的操作人字段。"""

TRADE_OPERATOR_FIELDS = {"BUY": "business_responsible_ids", "SELL": "sell_responsible_ids"}


def event_operator_ids(kind: str, extra: dict | None, selected: list[int] | None) -> list[int] | None:
    """显式选择（包括清空）优先，缺省时只继承同类业务操作人。"""
    if selected is not None or kind not in TRADE_OPERATOR_FIELDS:
        return selected
    responsible = (extra or {}).get(TRADE_OPERATOR_FIELDS[kind])
    return list(responsible) if isinstance(responsible, list) else None
