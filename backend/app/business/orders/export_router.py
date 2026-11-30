"""订单台账 CSV / XLSX 导出接口。"""
from datetime import date
from typing import Literal

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.database import get_db
from app.core.security import (
    PERM_FINANCE_READ,
    PERM_ORDER_CREATE,
    PERM_REPORT_EXPORT,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.enums import AuditAction
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.export import build_list_csv
from app.settings.lists.file_response import CSV_MEDIA_TYPE, XLSX_MEDIA_TYPE, file_response
from app.business.orders.queries import list_orders as orders_list_orders
from app.business.orders.query_params import order_list_filters
from app.business.orders.ledger_export_rows import prepare_ledger_export_rows
from app.business.orders.router_outputs.list_payload import order_list_payload
from app.business.orders.export_columns import ORDER_DETAIL_EXPORT_COLUMNS
from app.business.orders.export_fields import _order_detail_export_fields
from app.business.orders.export_identity import import_identity_columns
from app.business.orders.export_references import _detail_value_labels, iter_order_export_details, user_name_map
from app.business.orders.export_workbook import build_order_workbook


export_router = APIRouter(tags=["ORD-01/02 订单与事件"])
read_orders = require_permissions(PERM_ORDER_CREATE, PERM_FINANCE_READ, require_all=False)
export_access = require_permissions(PERM_REPORT_EXPORT)


@export_router.get("/orders/export.csv")
def export_orders_csv(
    mode: Literal["full", "visible"] = Query(default="full"),
    filters: dict = Depends(order_list_filters),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_orders,
    _exporter: CurrentUser = export_access,
) -> Response:
    """订单台账按「设置 → 列表字段」的可见列导出 CSV：同 /orders 筛选口径，全量不分页。
    mine=true 时与「我的订单」视图一致，只导出我负责/我执行的订单。"""
    orders = orders_list_orders(db, **filters, limit=None, offset=0, user=_user)
    rows = order_list_payload(db, orders)
    if mode == "full":
        value_labels = {**list_labels.get_value_labels(db, "LEDGER"), **_detail_value_labels(db)}
        names = user_name_map(db)
        for row, (order, detail, profile) in zip(rows, iter_order_export_details(db, orders, _user), strict=True):
            row.update(_order_detail_export_fields(detail, value_labels, names, profile))
    prepare_ledger_export_rows(rows)
    config = configs.get_config(db, "LEDGER")
    csv_text, meta = build_list_csv(
        db,
        "LEDGER",
        rows,
        extra_columns=[*import_identity_columns(config, include_profit_rule=True), *ORDER_DETAIL_EXPORT_COLUMNS] if mode == "full" else None,
        include_row_type=mode == "full",
        readable_values=mode == "visible",
    )
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="LEDGER",
        actor=_user.username,
        after={"rows": len(rows), "column_count": meta["column_count"], "mode": mode},
    )
    return file_response(csv_text, f"订单台账-{date.today().isoformat()}.csv", CSV_MEDIA_TYPE)


@export_router.get("/orders/export.xlsx")
def export_orders_xlsx(
    mode: Literal["full", "readable"] = Query(default="full"),
    filters: dict = Depends(order_list_filters),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_orders,
    _exporter: CurrentUser = export_access,
) -> Response:
    """订单台账导出 Excel：Sheet「主订单信息」= 列表可见列，Sheet「详情信息」= 订单详情全字段。

    与 /orders/export.csv 同筛选口径、同全量不分页口径；两个 sheet 靠「订单号」关联，
    故详情 sheet 首列固定带订单号。详情 sheet 用两级表头，一级板块为真合并单元格。
    """
    orders = orders_list_orders(db, **filters, limit=None, offset=0, user=_user)
    rows = order_list_payload(db, orders)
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


