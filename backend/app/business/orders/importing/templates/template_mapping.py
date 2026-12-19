"""订单主表的标准字段、来源列映射与空值填充，供模板下载、预检及执行共用。"""
from __future__ import annotations

from dataclasses import replace
from json import loads

from app.core.errors import Validation

from app.business.orders.importing.parsing.parser import MAX_COLUMNS, REFERENCE_HEADER, ImportTable
from app.business.orders.importing.field_definitions import MAIN_FIELDS


def template_rules(raw: str) -> tuple[dict[str, str], dict[str, str]]:
    if not raw:
        return {}, {}
    try:
        rules = loads(raw)
    except (ValueError, RecursionError) as exc:
        raise Validation("导入模板格式无效") from exc
    if not isinstance(rules, dict) or set(rules) - {"aliases", "defaults"}:
        raise Validation("导入模板配置无效")
    for group in ("aliases", "defaults"):
        mapping = rules.get(group)
        if isinstance(mapping, dict) and "游戏/产品类型" in mapping:
            if "游戏类型" in mapping:
                raise Validation("导入模板的游戏类型字段重复")
            rules[group] = {("游戏类型" if key == "游戏/产品类型" else key): value for key, value in mapping.items()}
    aliases, defaults = rules.get("aliases", {}), rules.get("defaults", {})
    labels = {label for _, label in MAIN_FIELDS}
    for mapping, allowed in ((aliases, labels), (defaults, {"业务类型", "游戏类型"})):
        if not isinstance(mapping, dict) or set(mapping) - allowed:
            raise Validation("导入模板含不支持的字段")
        for value in mapping.values():
            if (not isinstance(value, str) or not value or value != value.strip() or len(value) > 64
                    or not value.isprintable() or value.startswith(("=", "+", "-", "@", "__"))):
                raise Validation("模板列名或默认值无效")
    if len(set(aliases.values())) != len(aliases) or any(
        label in labels | {REFERENCE_HEADER, "游戏/产品类型", "业务模式", "订单号", "库存编号", "行类型"} for label in aliases.values()
    ):
        raise Validation("导入列名重复或与系统列冲突")
    return aliases, defaults


def map_main_table(table: ImportTable, raw: str) -> ImportTable:
    aliases, defaults = template_rules(raw)
    if not aliases and not defaults:
        return table
    if "订单号" in table.headers:
        raise Validation("完整订单回流请使用原始模板")
    reverse = {source: target for target, source in aliases.items()}
    missing = set(reverse) - set(table.headers)
    if missing:
        raise Validation("文件缺少映射列", details={"columns": sorted(missing)})
    headers = tuple(reverse.get(name, name) for name in table.headers)
    if len(set(headers)) != len(headers):
        raise Validation("映射后出现重复列名")
    added = tuple(key for key in defaults if key not in headers)
    if len(headers) + len(added) > MAX_COLUMNS:
        raise Validation("映射后列数过多")
    rows = tuple(replace(row, values=tuple(
        defaults.get(key, value) if not value.strip() else value
        for key, value in zip(headers, row.values, strict=True)
    ) + tuple(defaults[key] for key in added)) for row in table.rows)
    return ImportTable(headers + added, rows)
