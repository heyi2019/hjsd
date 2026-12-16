"""订单导入的操作、资金与返点明细预检。"""
from __future__ import annotations

from app.core.errors import Validation

from app.business.orders.importing.parsing.cashflow_codes import cashflow_source_error, direction_for_cashflow_number, parse_cashflow_values
from app.business.orders.importing.parsing.date_values import parse_date_only, parse_optional_local_time
from app.business.orders.importing.parsing.detail_records import CSV_DETAIL_FIELDS, detail_records
from app.business.orders.importing.parsing.event_amounts import parse_event_amount
from app.business.orders.importing.parsing.event_codes import EVENT_CODES
from app.business.orders.importing.parsing.parser import ImportTable
from .details import SECTION_LABELS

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
            detail_rows = detail_records(tables, records, actions, section=name, label=SECTION_LABELS[name])
        except Validation as exc:
            detail_errors.append({"sheet": exc.details.get("sheet", SECTION_LABELS[name]),
                                  "row": exc.details.get("row"), "message": exc.message})
            continue
        for sheet, row_number, item in detail_rows:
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
            if name == "events":
                event_type = EVENT_CODES.get(item.get("动作", "").strip().upper())
                if event_type in {"BUY", "SELL", "CANCEL"}:
                    try:
                        parse_event_amount(event_type, item.get("金额", ""))
                    except Validation as exc:
                        detail_errors.append({"sheet": sheet, "row": row_number, "message": exc.message})
            if name == "cashflows" and direction_for_cashflow_number(item.get("方向", ""), item.get("流水号", "")) is None:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": "流水号须与收入或支出方向对应"})
            if name == "cashflows":
                source_error = cashflow_source_error(
                    item.get("来源类型", "").strip().upper(),
                    item.get("来源编号", "").strip().upper(),
                    item.get("登记入口", "").strip().upper() or None,
                )
                if source_error:
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": source_error})
                try:
                    parse_cashflow_values(item, item.get("来源类型", "").strip().upper())
                except Validation as exc:
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": exc.message})
