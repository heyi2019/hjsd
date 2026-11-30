"""finance 领域共用的输入校验。"""
from __future__ import annotations

from typing import Any

from app.core.errors import Validation


def _text(
    value: Any,
    *,
    field: str,
    message: str,
    required: bool = True,
    uppercase: bool = False,
    type_message: str | None = None,
) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str):
        raise Validation(type_message or f"{field} 必须为文本", details={"field": field})
    text = value.strip()
    if required and not text:
        raise Validation(message, details={"field": field})
    return text.upper() if uppercase else text

