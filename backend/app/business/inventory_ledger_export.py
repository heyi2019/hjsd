"""库存台账导出：筛选、明细汇总与 CSV 拼装全部由后端负责。"""
from __future__ import annotations

import csv
import io
from collections.abc import Sequence
from typing import Any

from app.core.security import CurrentUser
from app.core.csv_cells import spreadsheet_csv_cell
from app.settings.field_definitions.classification import classification_for_order_type
from app.shared.games.game_references import game_reference_labels
from app.business.shared.order_detail.view.execution import load_order_execution_detail as load_order_execution
from app.business.shared.order_detail.view.execution_export import load_order_execution_details_for_export as load_order_execution_batch
from app.business.inventory.schemas import AccountOut
from app.business.shared.customer_display import format_order_customers, order_customers_by_order
from app.business.inventory.exporting.export_rows import (
    BUSINESS_MODE_LABEL, INVENTORY_EXPORT_HEADERS, INVENTORY_STATUS_LABEL, INVENTORY_TYPE_LABEL,
    _detail_text, _historical_label, _minute, _row,
)
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.export_values import readable_value
from app.settings.lists.scopes import UI_ONLY_KEYS
from app.settings.lists.xlsx import new_workbook, write_sheet, xlsx_bytes


def _load_export_details(db: Any, batch: Sequence[tuple[Any, Any]], accounts: Sequence[AccountOut], user: CurrentUser) -> list[Any]:
    """批量读取失败时隔离逐单恢复，无法读取的明细保留空位。"""
    try:
        with db.begin_nested():
            details = load_order_execution_batch(
                db, [order.id for _, order in batch], user,
                account_outputs_by_order={order.id: account for (_, order), account in zip(batch, accounts, strict=True)},
            )
            if len(details) != len(batch):
                raise ValueError("订单详情数量不匹配")
            return details
    except Exception:
        details = []
        for _, order in batch:
            try:
                with db.begin_nested():
                    detail = load_order_execution(db, order.id, user)
                details.append(detail)
            except Exception:
                details.append(None)
        return details


def build_inventory_ledger_csv(
    pairs: Sequence[tuple[Any, Any]],
    accounts: Sequence[AccountOut],
    *,
    db: Any,
    user: CurrentUser,
) -> tuple[str, int]:
    if len(pairs) != len(accounts):
        raise ValueError("库存与账号数量不匹配")
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow(INVENTORY_EXPORT_HEADERS)
    game_labels, channel_labels = game_reference_labels(db)
    failed_details = 0
    for start in range(0, len(pairs), 500):
        batch = pairs[start:start + 500]
        details = _load_export_details(db, batch, accounts[start:start + 500], user)
        for (_, order), account_out, detail in zip(batch, accounts[start:start + 500], details, strict=True):
            if detail is None:
                failed_details += 1
            writer.writerow([spreadsheet_csv_cell(value) for value in _row(account_out, _detail_text(detail, order.id), game_labels, channel_labels, order)])
        del details, detail
    return f"\ufeff{output.getvalue()}", failed_details


def build_inventory_visible_csv(pairs: Sequence[tuple[Any, Any]], accounts: Sequence[AccountOut], *, db: Any) -> str:
    """按库存页面的列配置、顺序和行数据导出，不加载展开明细。"""
    if len(pairs) != len(accounts):
        raise ValueError("库存与账号数量不匹配")
    config = configs.get_config(db, "INVENTORY")
    columns = [column for column in config["columns"] if column["is_visible"] and column["key"] not in UI_ONLY_KEYS]
    labels = list_labels.get_value_labels(db, "INVENTORY")
    game_labels, _channel_labels = game_reference_labels(db)
    customers_by_order = order_customers_by_order(db, [order.id for _, order in pairs]) if any(column["key"] == "customers" for column in columns) else {}
    output = io.StringIO()
    writer = csv.writer(output, lineterminator="\r\n")
    writer.writerow([spreadsheet_csv_cell(column["label"]) for column in columns])
    for (_, order), account in zip(pairs, accounts, strict=True):
        classification = classification_for_order_type(order.order_type)
        inventory_type = account.inventory_type or (classification["business_type"] if classification else "")
        business_mode = classification["business_mode"] if classification else account.business_mode
        status = "IN_STOCK" if account.status == "WAITING" else "OUT_OF_STOCK"
        values = {
            "stock_no": account.stock_no or "-",
            "order_no": order.order_no or "-",
            "customers": format_order_customers(customers_by_order.get(order.id)) or "-",
            "inventory_entry_at": _minute(account.inventory_entry_at),
            "inventory_operator": account.inventory_operator or "-",
            "cost_amount": account.cost_amount,
            "account_game_type": _historical_label(order, "game_type", account.game_type, game_labels) or "-",
            "account_game_account": account.game_account or "-",
            "business_mode": BUSINESS_MODE_LABEL.get(business_mode or "", business_mode or "-"),
            "inventory_type": INVENTORY_TYPE_LABEL.get(inventory_type, inventory_type or "-"),
            "inventory_age": "-" if account.inventory_age_days is None else f"{account.inventory_age_days}天",
            "status": labels.get("status", {}).get(status, INVENTORY_STATUS_LABEL.get(status, status)),
        }
        cells = []
        for column in columns:
            key = column["key"]
            if column.get("custom") and column.get("source_key"):
                value = (order.form_extra or {}).get(column["source_key"], values.get(column["source_key"]))
                mapping = column.get("value_labels") or {}
                if value is None or value == "" or value == []:
                    value = "-"
                elif isinstance(value, list):
                    value = "、".join(mapping.get(str(item), str(item)) for item in value)
                elif isinstance(value, bool):
                    value = "是" if value else "否"
                elif isinstance(value, dict):
                    value = readable_value(value)
                else:
                    value = mapping.get(str(value), str(value))
            else:
                value = values.get(key, "-")
            cells.append(spreadsheet_csv_cell(value))
        writer.writerow(cells)
    return f"\ufeff{output.getvalue()}"


def build_inventory_workbook(pairs: Sequence[tuple[Any, Any]], accounts: Sequence[AccountOut], *, db: Any, user: CurrentUser) -> tuple[bytes, int]:
    """把库存与执行、资金明细分别导出为可筛选的行。"""
    if len(pairs) != len(accounts):
        raise ValueError("库存与账号数量不匹配")
    game_labels, channel_labels = game_reference_labels(db)
    headers = [header for header in INVENTORY_EXPORT_HEADERS if header not in {"执行明细", "资金明细"}]
    master, execution, finance = [], [], []
    failed = 0
    for start in range(0, len(pairs), 500):
        batch = pairs[start:start + 500]
        details = _load_export_details(db, batch, accounts[start:start + 500], user)
        for (_, order), account, detail in zip(batch, accounts[start:start + 500], details, strict=True):
            failed += detail is None
            item = dict(zip(INVENTORY_EXPORT_HEADERS, _row(account, _detail_text(detail, order.id), game_labels, channel_labels, order), strict=True))
            master.append({header: item[header] for header in headers})
            if detail is None or detail.detail_view is None:
                continue
            event_numbers = {event.id: event.event_no for item in detail.orders for event in item.events}
            for row in detail.detail_view.execution_rows:
                execution.append({"订单号": order.order_no, "事件号": event_numbers.get(row.event_id, ""), "分类": row.category, "动作": row.action, "时间": _minute(row.occurred_at), "金额": row.amount, "操作人": row.operator, "平台": row.platform, "备注": row.note})
            for row in detail.detail_view.finance_rows:
                finance.append({"订单号": order.order_no, "流水号": row.flow_no, "类型": row.type, "方向": row.direction, "金额": row.amount, "时间": _minute(row.occurred_at), "操作人": row.operator, "资金账户": row.pool_name, "备注": row.note})
    workbook = new_workbook(write_only=True)
    for title, records, columns in (
        ("库存台账", master, headers),
        ("执行明细", execution, ["订单号", "事件号", "分类", "动作", "时间", "金额", "操作人", "平台", "备注"]),
        ("资金明细", finance, ["订单号", "流水号", "类型", "方向", "金额", "时间", "操作人", "资金账户", "备注"]),
    ):
        write_sheet(workbook, title=title, rows=records, columns=[(name, name, True) for name in columns])
    return xlsx_bytes(workbook), failed


__all__ = ["build_inventory_ledger_csv", "build_inventory_visible_csv", "build_inventory_workbook"]
