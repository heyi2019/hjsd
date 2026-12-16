"""扩展字段「单值校验」的唯一纯函数（FORM-01 / BAS-04）。

被两个域共用，二者只在两处**业务策略**上不同，其余 6 类字段校验完全同源：

============  ==========================  ================================
策略          严格域（``strict=True``）     宽松域（``strict=False``）
============  ==========================  ================================
调用方        ``form_values``             ``form_field_rules``
             客户/账号/线索/合作方实体      订单/资金/分期/库存操作表单
空选项        SELECT 无选项 → 拒绝         SELECT 无选项 → 放行（动态字段
                                          运行期由主数据填充，如付款方式）
None          直接透传                     按字段类型校验（None 非合法值）
============  ==========================  ================================

未知字段类型在传入非空值时两域均拒绝；数据库也约束字段类型闭集。

DATE 统一校验日期字符串；带时间的值必须使用专门的时间字段。

本模块只校验「一个 definition 对一个 value」，不查库、不处理必填。取哪些
字段定义、必填/条件必填由两域各自的编排函数负责。
"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any, Protocol

from app.core.errors import Validation


class FieldDefinition(Protocol):
    """校验所需的最小字段定义接口（Orders/OrderFormField 的结构子集）。"""

    field_type: str
    label: str
    field_key: str
    options: list[Any] | None


def has_field_value(value: Any) -> bool:
    if isinstance(value, str):
        return bool(value.strip())
    return value is not None and value != "" and value != []


def field_is_required(definition: Any, values: Mapping[str, Any]) -> bool:
    condition = definition.required_when
    if not condition:
        return definition.required

    def matches(condition: Mapping[str, Any]) -> bool:
        dependency = values.get(condition.get("field"))
        if condition.get("op") == "filled":
            return has_field_value(dependency)
        current = dependency if isinstance(dependency, list) else [dependency]
        def condition_value(item: Any) -> str:
            if item is None:
                return ""
            if isinstance(item, bool):
                return "true" if item else "false"
            return str(item)
        hit = any(condition_value(item) in (condition.get("values") or []) for item in current)
        return not hit if condition.get("op") == "ne" else hit

    first = matches(condition)
    second = condition.get("second")
    if not second:
        return first
    return (first or matches(second)) if condition.get("join") == "any" else (first and matches(second))


def normalize_date_value(value: Any, definition: FieldDefinition) -> str:
    """校验并返回归一化的 ``YYYY-MM-DD``（两域共用的唯一 DATE 口径）。"""
    if not isinstance(value, str):
        raise Validation(
            f"字段 {definition.label} 必须为日期字符串",
            details={"field_key": definition.field_key},
        )
    text = value.strip()
    try:
        date.fromisoformat(text)
    except ValueError as exc:
        raise Validation(
            f"字段 {definition.label} 必须为 YYYY-MM-DD 日期",
            details={"field_key": definition.field_key},
        ) from exc
    return text



def _option_values(definition: FieldDefinition) -> list[str]:
    """读取规范化选项值；无效配置直接报错。"""
    values: list[str] = []
    for item in definition.options or []:
        if not isinstance(item, Mapping):
            raise Validation("字段选项须为对象", details={"field": "options"})
        text = str(item.get("value") or "").strip()
        if not text:
            raise Validation("字段选项 value 不能为空", details={"field": "options"})
        if not item.get("disabled", False):
            values.append(text)
    return values


def validate_field_value_for_edit(definition: FieldDefinition, value: Any, previous: Any, *, strict: bool = False) -> Any:
    """已有记录可保留已下线选项；新增选项仍按当前配置校验。"""
    if definition.field_type == "TEXT" and isinstance(value, str) and value == previous:
        return value
    if definition.field_type == "NUMBER" and type(value) in (int, float) and type(previous) in (int, float) and value == previous:
        return value
    if definition.field_type == "SELECT" and isinstance(value, str) and value == previous:
        return value
    if definition.field_type == "MULTI_SELECT" and isinstance(value, list) and isinstance(previous, list):
        if any(not isinstance(item, str) for item in value):
            return validate_field_value(definition, value, strict=strict)
        if len(set(value)) != len(value):
            raise Validation(f"字段 {definition.label} 的取值必须在选项内", details={"field_key": definition.field_key})
        added = [item for item in value if item not in previous]
        if added:
            validate_field_value(definition, added, strict=strict)
        return value
    return validate_field_value(definition, value, strict=strict)


def validate_field_value(
    definition: FieldDefinition, value: Any, *, strict: bool
) -> Any:
    """按字段类型校验单值；``strict`` 固化严格/宽松域的策略差异。

    返回归一化后的值（严格域直接落库；宽松域调用方忽略返回值、保留原值）。
    """
    if value is None and strict:
        return None

    kind = definition.field_type
    if kind == "NUMBER":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise Validation(
                f"字段 {definition.label} 必须为数字",
                details={"field_key": definition.field_key, "value": str(value)[:64]},
            )
        bounds = getattr(definition, "input_rules", None) or {}
        low, high = bounds.get("minimum"), bounds.get("maximum")
        if low is not None and not value >= low:
            raise Validation(f"字段 {definition.label} 不能小于 {low:g}", details={"field_key": definition.field_key})
        if high is not None and not value <= high:
            raise Validation(f"字段 {definition.label} 不能大于 {high:g}", details={"field_key": definition.field_key})
        return value
    if kind == "BOOLEAN":
        if not isinstance(value, bool):
            raise Validation(
                f"字段 {definition.label} 必须为布尔值",
                details={"field_key": definition.field_key},
            )
        return value
    if kind == "TEXT":
        if not isinstance(value, str):
            raise Validation(
                f"字段 {definition.label} 必须为字符串",
                details={"field_key": definition.field_key},
            )
        limit = (getattr(definition, "input_rules", None) or {}).get("max_length")
        if limit is not None and len(value) > limit:
            raise Validation(f"字段 {definition.label} 最多填写 {limit} 个字符", details={"field_key": definition.field_key})
        return value
    if kind == "DATE":
        return normalize_date_value(value, definition)

    if kind in {"SELECT", "MULTI_SELECT"}:
        options = _option_values(definition)
        if kind == "SELECT":
            if not isinstance(value, str):
                raise Validation(
                    f"字段 {definition.label} 必须为字符串",
                    details={"field_key": definition.field_key},
                )
            if strict and not options:
                raise Validation(
                    f"字段 {definition.label} 未配置有效选项",
                    details={"field_key": definition.field_key},
                )
            if definition.options and value not in options:
                raise Validation(
                    f"字段 {definition.label} 的取值必须在选项内",
                    details={"field_key": definition.field_key, "value": str(value)[:64]},
                )
            return value
        # MULTI_SELECT
        if not isinstance(value, list):
            raise Validation(
                f"字段 {definition.label} 必须为数组",
                details={"field_key": definition.field_key},
            )
        if any(not isinstance(item, str) for item in value):
            raise Validation(
                f"字段 {definition.label} 的选项必须为字符串",
                details={"field_key": definition.field_key},
            )
        if strict and not options:
            raise Validation(
                f"字段 {definition.label} 未配置有效选项",
                details={"field_key": definition.field_key},
            )
        has_dup = len(set(value)) != len(value)
        if has_dup or (definition.options and any(item not in options for item in value)):
            raise Validation(
                f"字段 {definition.label} 的取值必须在选项内",
                details={"field_key": definition.field_key},
            )
        return value

    raise Validation(
        f"字段类型不支持：{kind}",
        details={"field": definition.field_key, "field_type": kind},
    )
