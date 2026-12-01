"""导入资金明细的方向与流水号校验。"""
from __future__ import annotations

from app.shared.numbering import CASHFLOW_NUMBER_PATTERN, match_sequence_number

_DIRECTIONS = {"IN": "IN", "OUT": "OUT", "收入": "IN", "支出": "OUT"}


def direction_for_cashflow_number(direction: str, number: str) -> str | None:
    normalized = _DIRECTIONS.get(direction.strip().upper())
    match = match_sequence_number(CASHFLOW_NUMBER_PATTERN, number.strip().upper())
    if normalized is None or match is None or match.group(1) != ("SR" if normalized == "IN" else "ZC"):
        return None
    return normalized


def cashflow_source_error(source: str, source_id: str, entry_source: str | None) -> str | None:
    if entry_source not in {None, "ORDER_CASHFLOW"} or (entry_source and source != "MANUAL"):
        return "资金流水登记入口无效"
    if (source == "MANUAL" and source_id) or (source in {"ORDER_EVENT", "REVERSAL"} and not source_id) or source not in {"MANUAL", "ORDER_EVENT", "REVERSAL"}:
        return "关联业务的资金流水须连同来源凭证处理，不能作为手工流水导入"
    return None
