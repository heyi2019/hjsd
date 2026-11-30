"""订单 Excel 日常查看模式的数据整理。"""
from __future__ import annotations

import json

from app.business.orders.export_columns import ORDER_DETAIL_EXPORT_COLUMNS
from app.settings.lists.export_values import readable_details, readable_value


READABLE_STRUCTURED_KEYS = {
    "detail_order_extra", "detail_installment", "detail_installment_schedule",
    "detail_links", "detail_attachments", "detail_audit",
    "detail_buy_delivery_responsible", "detail_sell_delivery_responsible",
}


def prepare_readable_rows(main_rows: list[dict], detail_rows: list[dict], event_rows: list[dict]) -> tuple[list[dict], list[dict], list[dict]]:
    """将结构化详情展开为补充明细，原地移除已展开的列。"""
    supplement_rows: list[dict] = []
    event_rows = [row for row in event_rows if row.get("event_type") != "REBATE"]
    main_rows = [{key: readable_value(value) for key, value in row.items()} for row in main_rows]
    detail_labels = {key: label for key, label, _ in ORDER_DETAIL_EXPORT_COLUMNS}
    for row in detail_rows:
        for key in READABLE_STRUCTURED_KEYS:
            raw = row.pop(key, None)
            if raw is None:
                continue
            try:
                value = json.loads(raw)
            except (TypeError, ValueError):
                value = raw
            supplement_rows.extend({"order_no": row["order_no"], "category": detail_labels[key], "field": field, "value": item} for field, item in readable_details(value))
    for row in event_rows:
        raw = row.pop("import_form_extra", None)
        if not raw:
            continue
        try:
            value = json.loads(raw)
        except (TypeError, ValueError):
            value = raw
        supplement_rows.extend({"order_no": row["order_no"], "category": f"操作 {row.get('event_no') or ''}", "field": field, "value": item} for field, item in readable_details(value))
    return main_rows, event_rows, supplement_rows
