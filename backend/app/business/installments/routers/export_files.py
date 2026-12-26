"""用同一批可见合约和明细生成 CSV 或分表工作簿。"""
from app.settings.lists.export import list_csv_renderer
from app.settings.lists.export_values import inject_custom_columns, readable_details, readable_value
from app.settings.lists.scopes import UI_ONLY_KEYS
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.xlsx import new_workbook, write_sheet, xlsx_bytes
from .export_rows import (
    DISPOSITION_COLUMNS, SCHEDULE_COLUMNS, contract_rows, disposition_rows, related_orders, schedule_rows,
)

MAIN_EXTRAS = [
    ("installment_note", "备注", True),
    ("installment_delivered_on", "交付时间", True),
    ("installment_first_due_on", "首期到期日", True),
]
CSV_EXTRAS = MAIN_EXTRAS + [
    ("installment_form_extra", "操作扩展字段", True),
    ("installment_schedule", "期次明细", True),
    ("installment_dispositions", "处置记录", True),
]


def _inline(records, columns):
    return readable_value([{label: row[key] for key, label, _ in columns} for row in records])


def _supplements(rows):
    for row in rows:
        for field, item in readable_details(row["installment_form_extra"]):
            yield {"inst_no": row["inst_no"], "category": "操作扩展字段", "field": field, "value": item}


def _workbook(db, rows, outputs, labels, statuses, orders):
    config = configs.get_config(db, "INSTALLMENT")
    columns = [(col["key"], col["label"], col["is_visible"])
               for col in config["columns"] if col["key"] not in UI_ONLY_KEYS] + MAIN_EXTRAS
    workbook = new_workbook(write_only=True)
    main = ({key: readable_value(row.get(key)) for key, _, visible in columns if visible}
            for row in inject_custom_columns(rows, config))
    write_sheet(workbook, title="分期合约", rows=main, columns=columns, value_labels=labels)
    number = [("inst_no", "合约号", True)]
    write_sheet(workbook, title="期次明细", columns=number + SCHEDULE_COLUMNS, rows=(
        {"inst_no": output.inst_no, **period} for output in outputs for period in schedule_rows(output, statuses)
    ))
    write_sheet(workbook, title="处置记录", columns=number + DISPOSITION_COLUMNS, rows=(
        {"inst_no": output.inst_no, **record} for output in outputs for record in disposition_rows(output, orders)
    ))
    write_sheet(workbook, title="补充明细", rows=_supplements(rows), columns=number + [
        ("category", "类别", True), ("field", "项目", True), ("value", "内容", True),
    ])
    return xlsx_bytes(workbook), {"column_count": sum(bool(visible) for _, _, visible in columns)}


def export_file(db, outputs, user, *, is_workbook):
    labels = list_labels.get_value_labels(db, "INSTALLMENT")
    options = list_labels.option_labels_by_code(db, ("INSTALLMENT_STATUS", "SCHEDULE_STATUS"))
    statuses = {"PENDING": "待收", "PARTIAL": "部分收款", "PAID": "已收", "OVERDUE": "逾期",
                "WAIVED": "已减免", **options.get("SCHEDULE_STATUS", {})}
    rows = contract_rows(db, outputs, labels, options)
    orders = related_orders(db, outputs, user)
    if is_workbook:
        return _workbook(db, rows, outputs, labels, statuses, orders)
    for row, output in zip(rows, outputs, strict=True):
        row["installment_schedule"] = _inline(schedule_rows(output, statuses), SCHEDULE_COLUMNS)
        row["installment_dispositions"] = _inline(disposition_rows(output, orders), DISPOSITION_COLUMNS)
    render = list_csv_renderer(db, "INSTALLMENT", extra_columns=CSV_EXTRAS, readable_values=True,
                               dynamic_value_labels=labels)
    return render(rows)
