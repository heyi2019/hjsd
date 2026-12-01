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
