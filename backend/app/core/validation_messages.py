"""将请求校验错误翻成操作提示。只使用规则参数，不回显提交值。"""
from __future__ import annotations

import re
from typing import Any

_MESSAGES = {
    "missing": "此项必填",
    "extra_forbidden": "该字段不受支持，请刷新后重试",
    "int_parsing": "请输入整数", "int_type": "请输入整数", "int_from_float": "请输入整数",
    "decimal_parsing": "请输入有效数字", "decimal_type": "请输入有效数字",
    "float_parsing": "请输入有效数字", "float_type": "请输入有效数字",
    "string_type": "请输入文本", "string_pattern_mismatch": "请检查填写格式",
    "bool_parsing": "请选择是或否", "bool_type": "请选择是或否",
    "enum": "请选择有效选项", "literal_error": "请选择有效选项",
    "list_type": "请提供有效列表", "json_invalid": "请求格式有误，请刷新后重试",
}
_LIMITS = {
    "greater_than_equal": ("ge", "不能小于 {}"), "greater_than": ("gt", "必须大于 {}"),
    "less_than_equal": ("le", "不能大于 {}"), "less_than": ("lt", "必须小于 {}"),
    "string_too_short": ("min_length", "至少填写 {} 个字符"),
    "string_too_long": ("max_length", "最多填写 {} 个字符"),
    "too_short": ("min_length", "至少需要 {} 项"), "too_long": ("max_length", "最多允许 {} 项"),
}


def validation_message(error: dict[str, Any]) -> str:
    kind = error.get("type", "")
    if kind in _LIMITS:
        key, template = _LIMITS[kind]
        limit = error.get("ctx", {}).get(key)
        if limit is not None:
            return template.format(limit)
    if kind.startswith(("date_", "datetime_", "time_")):
        return "请检查日期或时间格式"
    if kind == "value_error":
        message = error.get("msg", "").removeprefix("Value error, ")
        if re.search(r"[一-鿿]", message):
            return message
    return _MESSAGES.get(kind, "请检查填写内容和格式")
