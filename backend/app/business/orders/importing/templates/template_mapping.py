"""订单主表的标准字段、来源列映射与空值填充，供模板下载、预检及执行共用。"""
from __future__ import annotations

from dataclasses import replace
from json import loads

from app.core.errors import Validation

from app.business.orders.importing.parsing.parser import MAX_COLUMNS, REFERENCE_HEADER, ImportTable

MAIN_FIELDS = (
    ("inventory_type", "业务类型"),
    ("account_game_type", "游戏/产品类型"), ("account_game_account", "游戏账号/产品"),
    ("inventory_entry_at", "入库时间"), ("inventory_operator", "入库操作人"),
    ("recovery_price", "回收价"), ("pickup_price", "提号价"),
    ("sale_at", "售卖时间"), ("sale_operator", "售卖操作人"),
    ("sale_amount", "售出金额"), ("profit_base", "代挂利润"),
    ("extra_income", "收入"), ("extra_income_at", "收入时间"),
    ("extra_expense", "支出"), ("extra_expense_at", "支出时间"),
    ("buy_rebate", "买号返点"), ("buy_rebate_at", "买号返点时间"),
    ("sell_rebate", "卖号返点"), ("sell_rebate_at", "卖号返点时间"),
)


def template_rules(raw: str) -> tuple[dict[str, str], dict[str, str]]:
    if not raw:
        return {}, {}
    try:
        rules = loads(raw)
    except (ValueError, RecursionError) as exc:
        raise Validation("导入模板格式无效") from exc
    if not isinstance(rules, dict) or set(rules) - {"aliases", "defaults"}:
        raise Validation("导入模板配置无效")
    aliases, defaults = rules.get("aliases", {}), rules.get("defaults", {})
    labels = {label for _, label in MAIN_FIELDS}
    for mapping, allowed in ((aliases, labels), (defaults, {"业务类型", "游戏/产品类型"})):
        if not isinstance(mapping, dict) or set(mapping) - allowed:
            raise Validation("导入模板含不支持的字段")
        for value in mapping.values():
            if (not isinstance(value, str) or not value or value != value.strip() or len(value) > 64
                    or not value.isprintable() or value.startswith(("=", "+", "-", "@", "__"))):
                raise Validation("模板列名或默认值无效")
    if len(set(aliases.values())) != len(aliases) or any(
        label in labels | {REFERENCE_HEADER, "业务模式", "订单号", "库存编号", "行类型"} for label in aliases.values()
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
