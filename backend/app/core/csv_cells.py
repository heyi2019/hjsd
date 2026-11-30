"""CSV 单元格公式防护及本系统导出值的回流还原。"""
from __future__ import annotations

import re
from typing import Any


_NUMBER_TEXT = re.compile(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\Z")


def _formula_like_csv_text(value: str) -> bool:
    if not value:
        return False
    stripped = value.lstrip(" \t\r\n\0")
    leading = value[:len(value) - len(stripped)]
    if any(char in "\t\r\n\0" for char in leading):
        return True
    if not stripped or stripped in {"+", "-"}:
        return False
    if stripped[0] in "+-" and _NUMBER_TEXT.fullmatch(stripped.strip()):
        return False
    return stripped[0] in "=+-@＝＋－＠"


def spreadsheet_csv_cell(value: Any) -> Any:
    """为公式样式文本加单引号，保留数值及原有单引号。"""
    if not isinstance(value, str):
        return value
    without_quotes = value.lstrip("'")
    if _formula_like_csv_text(value) or (without_quotes != value and _formula_like_csv_text(without_quotes)):
        return "'" + value
    return value


def restore_spreadsheet_csv_text(value: str) -> str:
    """恢复本系统 CSV 导出添加的单引号。"""
    if value.startswith("'") and _formula_like_csv_text(value.lstrip("'")):
        return value[1:]
    return value
