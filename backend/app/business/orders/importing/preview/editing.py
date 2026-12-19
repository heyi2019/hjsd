"""预览和确认共用主表与明细修改，按原始行顺序定位，编号由系统生成。"""
from dataclasses import replace
from datetime import date
from json import loads

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser

from ..number_reservations import preview_token
from ..history.snapshot import snapshot_orders
from app.core.write_revision import write_revision
from app.business.orders.importing.parsing.parser import ImportTable, parse_order_import
from app.business.orders.importing.templates.template_choices import active_template_options, main_choices
from app.business.orders.importing.templates.template_mapping import map_main_table
from app.business.orders.importing.field_definitions import MAIN_FIELDS
from .details import SECTION_LABELS
from .orders import preview_order_import


VOUCHER_FIELDS = {
    "events": ("动作时间", "操作人", "备注", "原因"),
    "cashflows": ("时间", "创建时间", "操作人", "备注"),
    "rebates": ("收到日期", "返点时间", "备注"),
}


def _voucher_fields(section: str, record: dict[str, str]) -> tuple[str, ...]:
    if section == "cashflows" and (record.get("来源类型", "").strip().upper() != "MANUAL"
                                    or record.get("来源编号", "").strip()):
        return ()
    if section == "rebates" and record.get("返点状态", "").strip().upper() not in {"", "ACTIVE", "有效"}:
        return ()
    return VOUCHER_FIELDS[section]


DETAIL_FIELDS = ("主表行号", "渠道 / 区服", "绑定手机号", "有无二次", "账号描述", "订单备注")


def editable_fields(table: ImportTable) -> list[str]:
    if "订单号" in table.headers:
        return []
    return [label for _, label in MAIN_FIELDS if label in table.headers]


def read_import_tables(filename: str, content: bytes, mapping: str = "") -> dict[str, ImportTable]:
    tables = parse_order_import(filename, content)
    if mapping:
        tables["main"] = map_main_table(tables["main"], mapping)
    return tables


def read_edited_tables(filename: str, content: bytes, edits: str, mapping: str = "") -> dict[str, ImportTable]:
    return apply_import_edits(read_import_tables(filename, content, mapping), edits)


def apply_import_edits(source: dict[str, ImportTable], edits: str) -> dict[str, ImportTable]:
    if not edits:
        return source
    tables = source.copy()
    try:
        changes = loads(edits)
    except (RecursionError, ValueError) as exc:
        raise Validation("预览修改格式无效") from exc
    if not isinstance(changes, dict):
        raise Validation("预览修改格式无效")
    fields = editable_fields(tables["main"])
    grouped = {name: {} for name in ("main", "details", *VOUCHER_FIELDS)}
    for key, patch in changes.items():
        if ":" not in key:
            grouped["main"][key] = patch
            continue
        section, _, index = key.partition(":")
        if section != "details" and section not in VOUCHER_FIELDS:
            raise Validation("预览修改表无效")
        grouped[section][index] = patch
    for section, patches in grouped.items():
        if not patches:
            continue
        table = tables.get(section)
        if section in VOUCHER_FIELDS:
            if table is None or "订单号" not in tables["main"].headers or "订单号" not in table.headers:
                raise Validation(f"{SECTION_LABELS[section]}须关联原订单号")
            tables[section] = _apply_patches(table, patches, [], section)
            continue
        if not fields or table is None or (section == "details" and "主表行号" not in table.headers):
            raise Validation("当前文件没有可编辑的订单或详情")
        allowed = fields if section == "main" else [name for name in DETAIL_FIELDS if name in table.headers]
        tables[section] = _apply_patches(table, patches, allowed)
    return tables


def _apply_patches(table: ImportTable, patches: dict, allowed: list[str], section: str = "") -> ImportTable:
    rows = list(table.rows)
    for key, patch in patches.items():
        if not key.isdecimal() or len(key) > 6 or int(key) >= len(rows) or str(int(key)) != key or not isinstance(patch, dict):
            raise Validation("预览修改行无效")
        index = int(key)
        values = list(rows[index].values)
        if section:
            record = dict(zip(table.headers, values, strict=True))
            allowed = [field for field in _voucher_fields(section, record) if field in record]
        for label, value in patch.items():
            if label not in allowed or not isinstance(value, str) or len(value) > 32767 or "\x00" in value:
                raise Validation("预览修改字段或内容无效", details={"row": rows[index].row})
            values[table.headers.index(label)] = value.strip()
        rows[index] = replace(rows[index], values=tuple(values))
    return replace(table, rows=tuple(rows))


def preview_edited_orders(
    session: Session, tables: dict[str, ImportTable], *, editable: bool, edited: bool, existing: str,
    sections: set[str], user: CurrentUser, pool_id: int | None = None,
) -> dict:
    main = tables["main"]
    numbers = [dict(zip(main.headers, row.values)).get("订单号", "").strip().upper() for row in main.rows]
    before = snapshot_orders(session, [n for n in numbers if n])
    fields = editable_fields(main) if editable and existing != "inventory" else []
    details = tables.get("details") if fields and "details" in sections else None
    try:
        result = preview_order_import(session, tables, existing=existing, sections=sections, user=user, pool_id=pool_id)
    except Validation as exc:
        location = exc.details or {}
        link_error = details is not None and location.get("field") == "主表行号"
        if not location.get("row") or (not link_error and location.get("field") not in fields):
            raise
        # 编号尚未分配时也保留所有行，允许直接修正首个无效值。
        result = dict(rows=[], available_sections={}, selected_sections=sorted(sections), detail_errors=[])
        if link_error:
            result["detail_errors"].append(dict(sheet=location["sheet"], row=location["row"], message=exc.message))
        for row in main.rows:
            affected = (row.sheet, row.row) == (location.get("sheet"), location["row"])
            result["rows"].append(dict(sheet=row.sheet, row=row.row, order_no="", action="error",
                                       errors=[exc.message] if affected else [], warnings=[]))
    if fields:
        result["choices"] = main_choices(*active_template_options(session))
        indices = {field: main.headers.index(field) for field in fields}
        for index, (source, target) in enumerate(zip(main.rows, result["rows"], strict=True)):
            target["edit_index"] = index
            target["values"] = {}
            for label, col in indices.items():
                value = source.values[col]
                if label.endswith("时间") and len(value.strip()) == 10:
                    try:
                        value = date.fromisoformat(value.strip()).isoformat() + " 00:00"
                    except ValueError:
                        pass  # 无效原值保留在预览中，供用户修正。
                target["values"][label] = value
    if details and "主表行号" in details.headers:
        result["choices"]["主表行号"] = [str(row.row) for row in main.rows]
        result["choices"]["有无二次"] = ["有", "无"]
        columns = {name: details.headers.index(name) for name in DETAIL_FIELDS if name in details.headers}
        result["editable_details"] = [
            dict(sheet=row.sheet, row=row.row, edit_index=index,
                 values={label: row.values[col] for label, col in columns.items()})
            for index, row in enumerate(details.rows)
        ]
    if edited and "订单号" in main.headers:
        result["numbering_token"] = preview_token(tables, sections, existing, pool_id)
    if editable and "订单号" in main.headers:
        for section in VOUCHER_FIELDS:
            table = tables.get(section)
            if section in sections and table and "订单号" in table.headers:
                result[f"editable_{section}"] = _voucher_rows(section, table, result["rows"])
        if result.get("editable_events") or result.get("editable_cashflows"):
            result.setdefault("choices", {})["操作人"] = active_template_options(session)[0]
    if not result["detail_errors"] and not any(row["errors"] for row in result["rows"]):
        result["revision"] = write_revision(preview_token(tables, sections, existing, pool_id), before)
    return result


def _voucher_rows(section: str, table: ImportTable, orders: list[dict]) -> list[dict]:
    skipped = {order["order_no"] for order in orders if order["action"] == "skip"}
    result = []
    for index, row in enumerate(table.rows):
        record = dict(zip(table.headers, row.values, strict=True))
        number = record["订单号"].strip().upper()
        if number in skipped:
            continue
        values = {name: record[name] for name in _voucher_fields(section, record) if name in record}
        if not values:
            continue
        data = dict(sheet=row.sheet, row=row.row, edit_index=index, values=values, order_no=number)
        if section == "events":
            data.update(event_no=record.get("事件号", ""), action=record.get("动作", ""), amount=record.get("金额", ""))
        else:
            rebate = section == "rebates"
            data.update(number=record.get("返点单号" if rebate else "流水号", ""),
                        kind=record.get("返点类型" if rebate else "方向", ""),
                        amount=record.get("返点金额" if rebate else "金额", ""),
                        pool_code=record.get("资金账户编码", ""))
        result.append(data)
    return result
