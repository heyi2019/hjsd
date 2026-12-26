"""订单台账 CSV / XLSX 导出接口。"""
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import (
    PERM_ORDER_READ,
    PERM_ORDER_EXPORT,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.enums import AuditAction
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.export import build_list_csv
from app.settings.lists.file_response import CSV_MEDIA_TYPE, XLSX_MEDIA_TYPE, file_response
from app.business.orders.querying.queries import list_orders as orders_list_orders
from app.business.orders.querying.query_params import order_list_filters
from .ledger_rows import prepare_ledger_export_rows
from app.business.orders.router_outputs.output_labels import _form_responsible_label
from app.business.orders.router_outputs.list_payload import order_list_payload
from app.business.shared.customer_display import format_order_customers
from .columns import ORDER_DETAIL_EXPORT_COLUMNS
from .fields import _order_detail_export_fields
from .identity import import_identity_columns
from .references import _detail_value_labels, iter_order_export_details, user_name_map
from .workbook import build_order_workbook


export_router = APIRouter(tags=["ORD-01/02 订单与事件"])
read_orders = require_permissions(PERM_ORDER_READ)
export_access = require_permissions(PERM_ORDER_EXPORT)


@export_router.get("/orders/export.csv")
def export_orders_csv(
    mode: Literal["full", "visible"] = Query(...),
    column_template: str | None = Query(None, max_length=8192),
    filters: dict = Depends(order_list_filters),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_orders,
    _exporter: CurrentUser = export_access,
) -> Response:
    """订单台账按「设置 → 列表字段」的可见列导出 CSV：同 /orders 筛选口径，全量不分页。
    mine=true 时与「我的订单」视图一致，只导出我负责/我执行的订单。"""
    if column_template is not None and mode != "visible":
        raise Validation("完整回流文件不能使用自定义导出列")
    page = orders_list_orders(db, **filters, limit=None, offset=0, user=_user)
    orders = page.orders
    rows = order_list_payload(db, orders, allocations=page.allocations, user=_user)
    if mode == "full":
        value_labels = {**list_labels.get_value_labels(db, "LEDGER"), **_detail_value_labels(db)}
        names = user_name_map(db)
        for row, (order, detail, profile) in zip(rows, iter_order_export_details(db, orders, _user, names), strict=True):
            if row.get("inventory_operator"):
                row["inventory_operator"] = _form_responsible_label(order.form_extra, names, None)
            row.update(_order_detail_export_fields(detail, value_labels, names, profile))
    prepare_ledger_export_rows(rows)
    if mode == "visible":
        rows = [{**row, "customers": format_order_customers(row.get("customers")) or "-"} for row in rows]
    config = configs.get_config(db, "LEDGER")
    csv_text, meta = build_list_csv(
        db,
        "LEDGER",
        rows,
        extra_columns=[*import_identity_columns(config, include_profit_rule=True), *ORDER_DETAIL_EXPORT_COLUMNS] if mode == "full" else None,
        include_row_type=mode == "full",
        readable_values=mode == "visible", column_template=column_template,
    )
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="LEDGER",
        actor=_user.username,
        after={"rows": len(rows), "column_count": meta["column_count"], "mode": mode,
               **({"column_template": column_template} if column_template else {})},
    )
    return file_response(csv_text, f"订单台账-{date.today().isoformat()}.csv", CSV_MEDIA_TYPE)


@export_router.get("/orders/export.xlsx")
def export_orders_xlsx(
    mode: Literal["full", "readable"] = Query(...),
    filters: dict = Depends(order_list_filters),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_orders,
    _exporter: CurrentUser = export_access,
) -> Response:
    """按当前筛选导出订单工作簿。

    完整回流包含主订单、详情、操作、资金和返点五张表；日常查看另含补充明细。
    明细以订单号关联，详情表使用分组表头。
    """
    page = orders_list_orders(db, **filters, limit=None, offset=0, user=_user)
    orders = page.orders
    rows = order_list_payload(db, orders, allocations=page.allocations, user=_user)
    content, workbook_meta = build_order_workbook(db, orders, rows, _user, mode)
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="LEDGER",
        actor=_user.username,
        after={"rows": len(rows), **workbook_meta},
    )
    return file_response(content, f"订单台账-{date.today().isoformat()}.xlsx", XLSX_MEDIA_TYPE)


