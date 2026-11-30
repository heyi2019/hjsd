"""订单导入明细关联与资金来源凭证预检。"""
from __future__ import annotations

from collections import Counter
import json

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser

from .date_values import parse_date_only, parse_optional_local_time
from .details import read_details
from .event_codes import EVENT_CODES
from .parser import CSV_DETAIL_FIELDS, ImportTable, detail_records

SECTION_LABELS = {"details": "详情信息", "events": "操作明细", "cashflows": "资金明细", "rebates": "返点明细"}


def preview_details(
    session: Session,
    tables: dict[str, ImportTable],
    records: list[dict],
    results: list[dict],
    sections: set[str],
    frequency: Counter,
    user: CurrentUser,
) -> tuple[dict, list[dict], dict, dict]:
    """检查明细表与主表的关联，读取可导入的只读详情。"""
    main = tables["main"]
    available = {name: len(table.rows) for name, table in tables.items() if name != "main"}
    detail_errors = []
    for name in sorted(sections):
        label = SECTION_LABELS[name]
        table = tables.get(name)
        if table is not None:
            if "订单号" not in table.headers:
                detail_errors.append({"sheet": label, "message": "明细缺少订单号列"})
                continue
            number_index = table.headers.index("订单号")
            for row in table.rows:
                if row.values[number_index].strip().upper() not in frequency:
                    detail_errors.append({"sheet": row.sheet, "row": row.row, "message": "明细的订单号未出现在主订单信息中"})
            continue
        # CSV 导出把明细放在订单行的 JSON 单元格里；无对应列时不能静默忽略选择。
        if name in {"events", "cashflows", "rebates"} and label in main.headers:
            available[name] = 0
            for row, record in zip(main.rows, records):
                raw = record[label].strip()
                if not raw:
                    continue
                try:
                    values = json.loads(raw)
                    if not isinstance(values, list):
                        raise ValueError("not a list")
                    available[name] += len(values)
                except (ValueError, TypeError):
                    detail_errors.append({"sheet": row.sheet, "row": row.row, "message": f"{label}须为明细数组"})
        elif name == "details" and any(header in main.headers for header in ("订单备注", "订单扩展字段", "渠道 / 区服")):
            available[name] = len(main.rows)
        else:
            detail_errors.append({"sheet": label, "message": f"文件缺少所选的{label}"})
    actions = {row["order_no"]: row["action"] for row in results}
    detail_values = {}
    if "details" in sections and not any(error["sheet"] == SECTION_LABELS["details"] for error in detail_errors):
        try:
            detail_values = read_details(session, tables, records, actions, user)
        except Validation as exc:
            columns = exc.details.get("columns") or []
            detail_errors.append({"sheet": exc.details.get("sheet", SECTION_LABELS["details"]),
                                  "row": exc.details.get("row"),
                                  "message": exc.message + (f"：{'、'.join(columns)}" if columns else "")})
    return available, detail_errors, detail_values, actions


def validate_financial_details(
    tables: dict[str, ImportTable],
    records: list[dict],
    sections: set[str],
    actions: dict,
    detail_errors: list[dict],
) -> None:
    """校验操作和资金明细是否保留可追溯的来源凭证。"""
    for name in ("events", "cashflows", "rebates"):
        if name not in sections or any(error["sheet"] == SECTION_LABELS[name] for error in detail_errors):
            continue
        try:
            detail_rows = detail_records(tables, records, section=name, label=SECTION_LABELS[name])
        except Validation as exc:
            detail_errors.append({"sheet": exc.details.get("sheet", SECTION_LABELS[name]),
                                  "row": exc.details.get("row"), "message": exc.message})
            continue
        for sheet, row_number, item in detail_rows:
            if actions.get(item.get("订单号", "").strip().upper()) == "skip":
                continue
            if name in tables:
                old_column, current_column = CSV_DETAIL_FIELDS[name]
                if item.get(old_column, "").strip():
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": f"{old_column}不是此表的字段，请使用{current_column}"})
            date_column = {"events": "动作时间", "cashflows": "时间", "rebates": "收到日期"}[name]
            raw_date = item.get(date_column, "").strip()
            try:
                parsed_date = parse_date_only(raw_date)
            except ValueError:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": f"{date_column}须填写有效日期，不能包含时间"})
            else:
                time_column = {"cashflows": "创建时间", "rebates": "返点时间"}.get(name)
                if time_column:
                    try:
                        parse_optional_local_time(item.get(time_column, ""), parsed_date)
                    except ValueError:
                        detail_errors.append({"sheet": sheet, "row": row_number, "message": f"{time_column}须与业务日期一致且不能包含时区"})
            if name == "events" and item.get("动作", "").strip().upper() not in EVENT_CODES:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": "该操作类型须与对应来源凭证一起处理"})
            if name == "cashflows" and item.get("来源类型", "").strip().upper() not in {"MANUAL", "ORDER_EVENT", "REVERSAL"}:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": "关联业务的资金流水须连同来源凭证处理"})
