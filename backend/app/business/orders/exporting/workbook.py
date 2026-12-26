"""组装订单台账工作簿及其审计元数据。"""
from typing import Literal

from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.scopes import UI_ONLY_KEYS
from app.settings.lists.export_values import inject_custom_columns, merge_static_value_labels
from app.settings.lists.xlsx import new_workbook, write_sheet, xlsx_bytes
from .columns import (
    CASHFLOW_EXPORT_COLUMNS, DETAIL_COLUMNS_MOVED_TO_SHEETS, DETAIL_EXPORT_HEADER_GROUPS,
    DETAIL_EXPORT_SUB_GROUPS, ORDER_DETAIL_EXPORT_COLUMNS, ORDER_EVENT_EXPORT_COLUMNS, REBATE_EXPORT_COLUMNS,
)
from .fields import (
    _cashflow_export_rows, _order_detail_export_fields, _order_event_export_rows, _rebate_export_rows,
)
from .identity import import_identity_columns
from .readable import READABLE_STRUCTURED_KEYS, prepare_readable_rows
from .references import _detail_value_labels, _pool_name_map, iter_order_export_details, user_name_map
from .ledger_rows import prepare_ledger_export_rows
from app.business.orders.router_outputs.output_labels import _form_responsible_label


def build_order_workbook(
    db: Session, orders: list[Order], rows: list[dict], user: CurrentUser, mode: Literal["full", "readable"],
) -> tuple[bytes, dict]:
    value_labels = merge_static_value_labels(
        {
            **list_labels.get_value_labels(db, "LEDGER"),
            **_detail_value_labels(db),
        }
    )
    main_value_labels = merge_static_value_labels(value_labels, scope_code="LEDGER")
    names = user_name_map(db, disambiguate=mode == "full")
    prepare_ledger_export_rows(rows)
    detail_rows: list[dict[str, object]] = []
    event_rows: list[dict[str, object]] = []
    cashflow_rows: list[dict[str, object]] = []
    rebate_rows: list[dict[str, object]] = []
    pool_names = _pool_name_map(db)
    for row, (order, detail, profile) in zip(rows, iter_order_export_details(db, orders, user, names), strict=True):
        if row.get("inventory_operator"):
            row["inventory_operator"] = _form_responsible_label(order.form_extra, names, None)
        order_no = row.get("order_no")
        detail_rows.append({"order_no": order_no, **_order_detail_export_fields(
            detail, value_labels, names, profile, include_separate_details=False,
        )})
        event_rows.extend(_order_event_export_rows(order_no, detail))
        cashflow_rows.extend(_cashflow_export_rows(order_no, detail, pool_names))
        rebate_rows.extend(_rebate_export_rows(order_no, detail))

    config = configs.get_config(db, "LEDGER")
    main_columns = [
        (column["key"], column["label"], column["is_visible"])
        for column in config["columns"]
        if column["key"] not in UI_ONLY_KEYS
    ]
    main_columns.extend(import_identity_columns(config, include_profit_rule=mode == "full"))
    main_rows = inject_custom_columns(rows, config)
    custom_keys = {column["key"] for column in config["columns"] if column.get("custom")}

    supplement_rows = []
    if mode == "readable":
        main_rows, event_rows, supplement_rows = prepare_readable_rows(main_rows, detail_rows, event_rows)

    workbook = new_workbook(write_only=True)
    write_sheet(
        workbook,
        title="主订单信息",
        rows=main_rows,
        columns=main_columns,
        value_labels={key: labels for key, labels in main_value_labels.items() if key not in custom_keys},
    )
    write_sheet(
        workbook,
        title="详情信息",
        rows=detail_rows,
        columns=[
            ("order_no", "订单号", True),
            *(
                column
                for column in ORDER_DETAIL_EXPORT_COLUMNS
                if column[0] not in DETAIL_COLUMNS_MOVED_TO_SHEETS and (mode != "readable" or column[0] not in READABLE_STRUCTURED_KEYS)
            ),
        ],
        value_labels=value_labels,
        header_groups={
            key: value
            for key, value in DETAIL_EXPORT_HEADER_GROUPS.items()
            if key not in DETAIL_COLUMNS_MOVED_TO_SHEETS
        },
        sub_header_groups=DETAIL_EXPORT_SUB_GROUPS,
    )

    # 三类明细各占一个 sheet：一单多行，列即字段，便于筛选与求和
    option_labels = list_labels.option_labels_by_code(
        db,
        (
            "ORDER_EVENT_TYPE",
            "FUND_FLOW_DIRECTION",
            "REBATE_TYPE",
        ),
    )
    # 操作明细保留回流所需字段，并按字段翻译可读文案。
    write_sheet(
        workbook,
        title="操作明细",
        rows=event_rows,
        columns=[column for column in ORDER_EVENT_EXPORT_COLUMNS if mode != "readable" or column[0] != "import_form_extra"],
        value_labels={
            "event_type": option_labels.get("ORDER_EVENT_TYPE", {}),
            "operation_type": value_labels["operation_type"],
            "delivery_direction": value_labels["delivery_direction"],
            "sale_mode": value_labels["sale_mode"],
            "portion": value_labels["portion"],
        },
    )
    # 资金明细：类别使用资金原因编码（SALE/INSTALLMENT_PAYMENT 等），不复用订单事件编码；
    # 现金性质与方向重复，已从列里移除，不再需要该枚举
    write_sheet(
        workbook,
        title="资金明细",
        rows=cashflow_rows,
        columns=CASHFLOW_EXPORT_COLUMNS,
        value_labels={
            "category": option_labels.get("ORDER_EVENT_TYPE", {}),
            "direction": option_labels.get("FUND_FLOW_DIRECTION", {}),
        },
    )
    write_sheet(
        workbook,
        title="返点明细",
        rows=rebate_rows,
        columns=REBATE_EXPORT_COLUMNS,
        value_labels={
            "rebate_type": option_labels.get("REBATE_TYPE", {}),
        },
    )
    if mode == "readable":
        write_sheet(workbook, title="补充明细", rows=supplement_rows, columns=[
            ("order_no", "订单号", True), ("category", "类别", True),
            ("field", "项目", True), ("value", "内容", True),
        ])
    content = xlsx_bytes(workbook)
    return content, {
        "column_count": sum(1 for _key, _label, visible in main_columns if visible),
        "format": "xlsx",
        "mode": mode,
        "sheets": ["主订单信息", "详情信息", "操作明细", "资金明细", "返点明细"] + (["补充明细"] if mode == "readable" else []),
        "detail_rows": {"events": len(event_rows), "cashflows": len(cashflow_rows), "rebates": len(rebate_rows)},
    }
