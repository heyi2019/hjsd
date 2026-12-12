"""预览和确认共用主表修改，按原始行顺序定位，编号由系统生成。"""
from dataclasses import replace
from json import loads

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser

from ..parser import ImportTable, parse_order_import
from ..template import MAIN_FIELDS
from ..template_choices import active_template_options, main_choices
from .orders import preview_order_import


def editable_fields(table: ImportTable) -> list[str]:
    if "订单号" in table.headers:
        return []
    return [label for _, label in MAIN_FIELDS if label in table.headers]


def read_edited_tables(filename: str, content: bytes, edits: str) -> dict[str, ImportTable]:
    tables = parse_order_import(filename, content)
    if not edits:
        return tables
    try:
        changes = loads(edits)
    except (RecursionError, ValueError) as exc:
        raise Validation("预览修改格式无效") from exc
    table = tables["main"]
    allowed = editable_fields(table)
    rows = list(table.rows)
    if not isinstance(changes, dict):
        raise Validation("预览修改格式无效")
    for key, patch in changes.items():
        if not key.isdecimal() or len(key) > 6 or int(key) >= len(rows) or str(int(key)) != key or not isinstance(patch, dict):
            raise Validation("预览修改行无效")
        index = int(key)
        values = list(rows[index].values)
        for label, value in patch.items():
            if label not in allowed or not isinstance(value, str) or len(value) > 32767 or "\x00" in value:
                raise Validation("预览修改字段或内容无效", details={"row": rows[index].row})
            values[table.headers.index(label)] = value.strip()
        rows[index] = replace(rows[index], values=tuple(values))
    tables["main"] = replace(table, rows=tuple(rows))
    return tables


def preview_edited_orders(
    session: Session, tables: dict[str, ImportTable], *, editable: bool, existing: str,
    sections: set[str], user: CurrentUser,
) -> dict:
    main = tables["main"]
    fields = editable_fields(main) if editable and existing != "inventory" else []
    try:
        result = preview_order_import(session, tables, existing=existing, sections=sections, user=user)
    except Validation as exc:
        location = exc.details or {}
        if not fields or location.get("field") not in fields or not location.get("row"):
            raise
        # 编号尚未分配时也保留所有行，允许直接修正首个无效值。
        result = dict(rows=[], available_sections={}, selected_sections=sorted(sections), detail_errors=[])
        for row in main.rows:
            affected = (row.sheet, row.row) == (location.get("sheet"), location["row"])
            result["rows"].append(dict(sheet=row.sheet, row=row.row, order_no="", action="error",
                                       errors=[exc.message] if affected else [], warnings=[]))
    if fields:
        result["choices"] = main_choices(*active_template_options(session))
        indices = {field: main.headers.index(field) for field in fields}
        for index, (source, target) in enumerate(zip(main.rows, result["rows"], strict=True)):
            target["edit_index"] = index
            target["values"] = {label: source.values[col] for label, col in indices.items()}
    return result
