"""导出时共享的值翻译、详情展开和自定义列注入。"""
from __future__ import annotations

import json
from typing import Any

from app.settings.field_definitions.value_labels import NESTED_VALUE_LABELS, PARTY_STATUS_LABELS
from app.settings.lists.export_labels import COLUMN_VALUE_LABELS, DETAIL_KEY_LABELS, DETAIL_PRUNED_KEYS


def readable_details(value: Any, path: str = "") -> list[tuple[str, Any]]:
    """将结构化信息展开为可筛选的字段和值，保留零和布尔值。"""
    if isinstance(value, dict):
        return [entry for key, child in value.items() for entry in readable_details(child, f"{path} / {key}" if path else str(key))]
    if isinstance(value, (list, tuple)):
        return [entry for index, child in enumerate(value, 1) for entry in readable_details(child, f"{path} / {index}" if path else str(index))]
    return [] if value is None or value == "" else [(path, value)]


def readable_value(value: Any) -> Any:
    if not isinstance(value, (dict, list, tuple)):
        return value
    if isinstance(value, (list, tuple)) and all(not isinstance(item, (dict, list, tuple)) for item in value):
        return "、".join(str(item) for item in value if item is not None)
    return "；".join(f"{key}：{item}" if key else str(item) for key, item in readable_details(value))


def merge_static_value_labels(
    value_labels: dict[str, dict[str, str]] | None,
    *, scope_code: str | None = None,
) -> dict[str, dict[str, str]]:
    """把闭集系统枚举的静态文案并入动态字典表。

    动态（option_sets / 自定义列快照）优先：管理员改了字典，导出口径跟着变；
    静态表只补没有字典行的列（业务模式 / 业务类型 / 库存状态 / 行标记等）。
    """
    merged: dict[str, dict[str, str]] = {
        key: dict(mapping) for key, mapping in COLUMN_VALUE_LABELS.items()
    }
    for key in ("delivery_direction", "sale_mode", "portion", "operation_type"):
        merged[key] = dict(NESTED_VALUE_LABELS[key])
    if scope_code in {"LEDGER", "RPT_ORDER_PROFIT"}:
        merged["status"] = {"ACTIVE": "进行中", "INSTALLMENT": "分期中", "COMPLETED": "已完成", "CANCELLED": "已取消"}
    elif scope_code in {"CUSTOMER", "COUNTERPARTY"}:
        merged["status"] = dict(PARTY_STATUS_LABELS)
    for key, mapping in (value_labels or {}).items():
        merged.setdefault(key, {}).update(mapping)
    return merged


def extra_field_value_labels(value_labels: dict[str, dict[str, str]]) -> dict[str, dict[str, str]]:
    """将自定义列映射到扩展字段原键，仅供扩展字段详情翻译。"""
    result = {key: dict(labels) for key, labels in value_labels.items()}
    for key, labels in value_labels.items():
        if key.startswith("extra:"):
            result.setdefault(key.removeprefix("extra:"), {}).update(labels)
    return result


def translate_details(value: Any, value_labels: dict[str, dict[str, str]] | None = None) -> Any:
    """保留结构并翻译导出明细，供工作表和 CSV 共用。

    明细 JSON 中文化（2026-11-18）：
    - 字典键按 `DETAIL_KEY_LABELS` 翻中文，`DETAIL_PRUNED_KEYS` 里的系统内部字段剔除；
    - 字典值按「列字典 → 字段级 `NESTED_VALUE_LABELS`」的顺序翻译，
      布尔值翻成 是/否；未知键与未知代码值一律保留原样。
    """
    labels = value_labels or {}
    def translate(item: Any, key: str | None = None) -> Any:
        if isinstance(item, dict):
            result: dict[str, Any] = {}
            for name, child in item.items():
                if name in DETAIL_PRUNED_KEYS or child is None:
                    # 系统内部字段与空值（null）都不进导出，减少明细 JSON 噪音
                    continue
                result[DETAIL_KEY_LABELS.get(name, name)] = translate(child, name)
            return result
        if isinstance(item, list):
            return [translate(child, key) for child in item]
        if isinstance(item, bool):
            return "是" if item else "否"
        if isinstance(item, str):
            mapping = labels.get(key or "")
            if mapping and item in mapping:
                return mapping[item]
            nested = NESTED_VALUE_LABELS.get(key or "")
            if nested and item in nested:
                return nested[item]
            return item
        return item

    return translate(value)


def detail_json(value: Any, value_labels: dict[str, dict[str, str]] | None = None) -> str:
    """将翻译后的明细写入单个 CSV 单元格。"""
    translated = translate_details(value, value_labels)
    # 顶层标量（如已翻成姓名的经办人列表）直接返回原文，不再包一层 JSON 引号
    if isinstance(translated, str):
        return translated
    return json.dumps(translated, ensure_ascii=False, separators=(",", ":"), default=str)


def inject_custom_columns(
    rows: list[dict[str, Any]], config: dict[str, Any]
) -> list[dict[str, Any]]:
    """把自定义列（`extra:{key}`）的值从行扩展字段平铺进明细行。

    CSV 与 xlsx 导出共用同一份注入逻辑，避免两种格式的取值口径漂移。
    """
    custom_sources = {
        column["key"]: (column["source_key"], column.get("value_labels") or {})
        for column in config["columns"]
        if column.get("custom") and column.get("source_key")
    }
    if not custom_sources:
        return list(rows)
    items: list[dict[str, Any]] = []
    for row in rows:
        item = dict(row)
        extras = item.get("extra_values") or item.get("form_extra") or {}
        snapshots = item.get("option_label_snapshot") or {}
        if isinstance(extras, dict):
            for key, (source_key, labels) in custom_sources.items():
                value = extras.get(source_key)
                label = snapshots.get(source_key) if isinstance(snapshots, dict) else None
                if isinstance(value, str) and isinstance(label, str):
                    item[key] = label
                elif isinstance(value, str):
                    item[key] = labels.get(value, value)
                elif isinstance(value, list) and (isinstance(label, dict) or labels):
                    translations = {**labels, **(label if isinstance(label, dict) else {})}
                    item[key] = [translations.get(entry, entry) if isinstance(entry, str) else entry for entry in value]
                else:
                    item[key] = value
        items.append(item)
    return items
