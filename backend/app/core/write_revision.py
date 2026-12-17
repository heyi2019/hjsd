"""用实际业务字段生成编辑版本，避免同一秒内两次保存共用时间戳。"""
from __future__ import annotations

import hashlib
import json
from datetime import date
from decimal import Decimal
from typing import Any

from pydantic import BaseModel

from app.core.errors import Conflict, ErrorCode


def _json_value(value: Any) -> Any:
    if isinstance(value, Decimal):
        return str(value.normalize()) if value else "0"
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, BaseModel):
        return value.model_dump(mode="json", exclude={"revision"})
    raise TypeError(type(value).__name__)


def write_revision(*values: Any) -> str:
    data = json.dumps(values, default=_json_value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(data.encode()).hexdigest()


def check_revision(expected: str | None, actual: str, label: str) -> None:
    if expected is not None and expected != actual:
        raise Conflict(f"{label}已变化，请刷新后重新核对。", code=ErrorCode.VERSION_CONFLICT)
