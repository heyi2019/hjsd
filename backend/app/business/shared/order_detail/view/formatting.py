"""订单详情事件的展示格式。"""
from typing import Any


def format_event_operator(event: Any) -> str:
    names = getattr(event, "operator_names", None) or []
    return "、".join(names) or getattr(event, "operator", None) or "-"
