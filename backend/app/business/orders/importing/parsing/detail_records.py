"""将订单导入的工作表和 CSV 明细转换为统一记录。"""
from __future__ import annotations

import json

from app.core.errors import Validation
from app.business.orders.importing.parsing.parser import ImportTable

CSV_DETAIL_FIELDS = {"events": ("发生日期", "动作时间"), "cashflows": ("发生日期", "时间"), "rebates": ("金额", "返点金额")}

def detail_records(
    tables: dict[str, ImportTable], records: list[dict[str, str]], actions: dict[str, str], *, section: str, label: str,
) -> list[tuple[str, int, dict[str, str]]]:
    """读取参与导入的订单明细，并保留原文件行号。"""
    table = tables.get(section)
    result = []
    if table is not None:
        for row in table.rows:
            item = dict(zip(table.headers, row.values))
            if actions.get(item.get("订单号", "").strip().upper()) != "skip":
                result.append((row.sheet, row.row, item))
        return result
    for source, record in zip(tables["main"].rows, records, strict=True):
        if actions.get(record.get("订单号", "").strip().upper()) == "skip":
            continue
        try:
            values = json.loads(record.get(label) or "[]")
            if not isinstance(values, list) or any(not isinstance(value, dict) for value in values):
                raise ValueError("not an object list")
        except (ValueError, TypeError) as exc:
            raise Validation(f"{label}必须是明细对象数组", details={"sheet": source.sheet, "row": source.row}) from exc
        for value in values:
            row = {str(key): "" if item is None else str(item) for key, item in value.items()}
            if section in CSV_DETAIL_FIELDS:
                source_key, target_key = CSV_DETAIL_FIELDS[section]
                if source_key in row:
                    source_value = row.pop(source_key)
                    if row.get(target_key) and source_value and row[target_key] != source_value:
                        raise Validation(f"{label}的{source_key}与{target_key}不一致", details={"sheet": source.sheet, "row": source.row})
                    if not row.get(target_key):
                        row[target_key] = source_value
            row["订单号"] = record["订单号"]
            result.append((source.sheet, source.row, row))
    return result
