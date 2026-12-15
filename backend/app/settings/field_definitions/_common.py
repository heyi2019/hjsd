"""设置主数据写入使用的校验与快照工具。"""
from __future__ import annotations
import re
from collections.abc import Sequence
from typing import Any, Protocol, TypeVar
from sqlalchemy.orm import Session
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.domain.foundation import OrderTypeDef
# 业务代码为紧凑大写字母数字（HS / TB2）。
ORDER_TYPE_CODE_PATTERN = re.compile(r"^[A-Z0-9]{2,10}$")
_NOT_PROVIDED = object()
# --------------------------------------------------------------------- 内部工具
def _snapshot(obj: Any, fields: Sequence[str]) -> dict[str, Any]:
    return {name: getattr(obj, name, None) for name in fields}
def _normalize_code(value: object) -> str:
    code = value.strip().upper() if isinstance(value, str) else ""
    if not ORDER_TYPE_CODE_PATTERN.match(code):
        raise Validation(
            "code 必须为 2-10 位大写字母或数字",
            details={"field": "code", "value": value},
        )
    return code
def _required_name(value: str, *, field: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise Validation("名称不能为空", details={"field": field})
    if "\x00" in value:
        raise Validation("名称不能包含空字符", details={"field": field})
    return value.strip()
def _required_pool_type(value: object) -> str:
    if not isinstance(value, str) or not value.strip():
        raise Validation("pool_type 不能为空", details={"field": "pool_type"})
    return value.strip()
def _non_negative_int(value: object, *, field: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise Validation(
            "排序值必须为非负整数" if field == "sort_order" else f"{field} 必须为非负整数",
            details={"field": field, "value": value},
        )
    if value < 0:
        raise Validation("排序值不能为负数" if field == "sort_order" else f"{field} 不能为负数", details={"field": field, "value": value})
    return value
def _get_order_type_or_404(session: Session, order_type_id: int) -> OrderTypeDef:
    order_type = session.get(OrderTypeDef, order_type_id)
    if order_type is None:
        raise NotFound("业务类型不存在", details={"order_type_id": order_type_id})
    return order_type


class _SortableMasterData(Protocol):
    id: int
    sort_order: int


_MasterData = TypeVar("_MasterData", bound=_SortableMasterData)


def apply_master_order(
    rows: Sequence[_MasterData], ids: list[int], expected_ids: list[int], *, label: str,
) -> list[_MasterData]:
    current = [row.id for row in rows]
    if current != expected_ids:
        raise Conflict(f"{label}顺序已变更，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    if len(ids) != len(current) or set(ids) != set(current):
        raise Validation(f"{label}排序列表不完整")
    by_id = {row.id: row for row in rows}
    ordered = [by_id[item_id] for item_id in ids]
    for index, row in enumerate(ordered):
        row.sort_order = index
    return ordered
