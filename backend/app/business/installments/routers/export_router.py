"""分期合约 CSV 与 Excel 导出。"""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy import Integer, any_, cast, select
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_INSTALLMENT_EXPORT
from app.settings.auth.session import require_permissions
from app.domain.enums import AuditAction, OrderType
from app.domain.trade_models.order import Order
from app.business.installments.queries.contracts import list_installments
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.export import build_list_csv
from app.settings.lists.export_values import extra_field_value_labels, inject_custom_columns, readable_details, readable_value, translate_details
from app.settings.lists.scopes import UI_ONLY_KEYS
from app.settings.lists.file_response import CSV_MEDIA_TYPE, XLSX_MEDIA_TYPE, file_response
from app.settings.lists.xlsx import new_workbook, write_sheet, xlsx_bytes
from app.shared.audit import record_audit
from app.shared.games.game_references import game_reference_labels
from app.shared.scope import owner_scope_filter
from ._access import read_access
from ._filters import installment_filters
from app.business.shared.installment_operation_keys import operation_action
from .operation_access import without_mirrored_fields
from .responses import installment_details

INSTALLMENT_DETAIL_EXPORT_COLUMNS = [
    ("installment_note", "备注", True),
    ("installment_delivered_on", "交付时间", True),
    ("installment_first_due_on", "首期到期日", True),
    ("installment_form_extra", "操作扩展字段", True),
    ("installment_schedule", "期次明细", True),
    ("installment_dispositions", "处置记录", True),
]

router = APIRouter(tags=["HS-01 分期合约"])


@router.get("/installments/export.csv")
@router.get("/installments/export.xlsx")
def export_installments_csv(
    request: Request,
    filters: dict = Depends(installment_filters),
    sort_desc: bool = Query(default=False),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
    _exporter: CurrentUser = require_permissions(PERM_INSTALLMENT_EXPORT),
) -> Response:
    """分期与回款按可见列导出 CSV：同 /installments 口径，天然全量。"""
    items = list_installments(
        db,
        **filters,
        sort_desc=sort_desc,
        user=_user,
    )
    is_workbook = request.url.path.endswith(".xlsx")
    outputs = installment_details(db, items, _user)
    # 主表不展开子表，期次、处置和动作仅在各自的导出路径序列化。
    nested = {"order", "schedules", "dispositions", "operation_operators", "available_actions", "next_payment"}
    rows = [output.model_dump(mode="python", exclude=nested) for output in outputs]
    value_labels = list_labels.get_value_labels(db, "INSTALLMENT")
    extra_labels = extra_field_value_labels(value_labels)
    games, _channels = game_reference_labels(db)
    status_options = list_labels.option_labels_by_code(db, ("INSTALLMENT_STATUS", "SCHEDULE_STATUS"))
    contract_status = {"ACTIVE": "还款中", "PENDING": "还款中", "OVERDUE": "逾期", "SETTLED": "已结清", "DELIVERED": "已交付", "DEFAULTED": "违约", "CLOSED": "已关闭", "CANCELLED": "已取消", **status_options.get("INSTALLMENT_STATUS", {})}
    for row, output in zip(rows, outputs, strict=True):
        order = output.order
        row["order"] = order.order_no
        row["business"] = {"SELF": "自营", "DISTRIBUTION": "分销"}.get(order.account_business_mode, order.account_business_mode or "-")
        row["order_type"] = {
            OrderType.HS.value: "回收", OrderType.TH.value: "提号", OrderType.DG.value: "代挂",
        }.get(order.order_type, order.order_type)
        row["product"] = " / ".join(filter(None, (games.get(order.account_game_type, order.account_game_type), order.account_game_account))) or "-"
        row["party"] = order.party_name or "-"
        row["receivable"] = row["total_receivable"]
        row["bad_debt"] = output.bad_debt_amount
        row["status"] = ("待确认结清" if output.display_status == "RECOVERY_PENDING"
                         else contract_status.get(output.display_status, output.display_status))
        # 列表列注册表里「剩余」的列 key 是 remaining，而响应字段是 remaining_receivable；
        # 直接读取输出模型的计算字段，保证导出与列表接口使用同一服务端口径。
        row["remaining"] = row["remaining_receivable"]
        row["installment_note"] = row.get("note")
        row["installment_delivered_on"] = row.get("delivered_on")
        row["installment_first_due_on"] = row.get("first_due_on")
        snapshot = output.form_extra
        extras = {}
        for index, operation in enumerate(output.operation_operators, 1):
            if not operation.form_extra:
                continue
            snapshot = without_mirrored_fields(snapshot, operation.form_extra)
            action = operation_action(operation.operation_key)
            label = {"PAY": "收款", "SETTLE": "提前结清", "CONFIRM_RECOVERY": "确认追偿结清",
                     "WAIVE": "减免", "EXTEND": "延期", "DEFAULT": "登记违约",
                     "RECOVER": "回收", "CANCEL": "终止", "DELIVER": "交付"}.get(action, action)
            suffix = "（已冲销）" if operation.is_reversed else ""
            if operation.historical_action and action in {"SETTLE", "CONFIRM_RECOVERY"}:
                suffix = "（历史）"
            extras[f"{label} {operation.flow_no or index}{suffix}"] = operation.form_extra
        row["installment_form_extra"] = translate_details({**(snapshot or {}), **extras}, extra_labels)
        if not is_workbook:
            row["installment_schedule"] = translate_details(
                [{**item.model_dump(mode="json", exclude={"display_status"}), "status": item.display_status,
                  "available_actions": []} for item in output.schedules],
                value_labels,
            )
            row["installment_dispositions"] = translate_details(
                [item.model_dump(mode="json") for item in output.dispositions],
                value_labels,
            )
    if is_workbook:
        config = configs.get_config(db, "INSTALLMENT")
        main_columns = [(col["key"], col["label"], col["is_visible"]) for col in config["columns"] if col["key"] not in UI_ONLY_KEYS]
        main_columns.extend(column for column in INSTALLMENT_DETAIL_EXPORT_COLUMNS[:-2] if column[0] != "installment_form_extra")
        supplement_rows = []
        for row in rows:
            value = row["installment_form_extra"]
            supplement_rows.extend({"inst_no": row["inst_no"], "category": "操作扩展字段", "field": field, "value": item} for field, item in readable_details(value))
        schedule_rows = [{"inst_no": output.inst_no, **schedule.model_dump(mode="python"), "status": schedule.display_status} for output in outputs for schedule in output.schedules]
        disposition_rows = [{"inst_no": output.inst_no, **disposition.model_dump(mode="python")} for output in outputs for disposition in output.dispositions]
        related_ids = {row["related_order_id"] for row in disposition_rows if row["related_order_id"] is not None}
        related_query = select(Order.id, Order.order_no).where(Order.id == any_(cast(list(related_ids), ARRAY(Integer))))
        scope = owner_scope_filter(Order.owner_id, _user, db)
        if scope is not None:
            related_query = related_query.where(scope)
        related_orders = dict(db.execute(related_query).all()) if related_ids else {}
        for row in disposition_rows:
            row["related_order_no"] = related_orders.get(row["related_order_id"], "")
        workbook = new_workbook(write_only=True)
        main_rows = [{key: readable_value(value) for key, value in row.items()} for row in inject_custom_columns(rows, config)]
        write_sheet(workbook, title="分期合约", rows=main_rows, columns=main_columns, value_labels=value_labels)
        schedule_status = {"PENDING": "待收", "PARTIAL": "部分收款", "PAID": "已收", "OVERDUE": "逾期", "WAIVED": "已减免", **status_options.get("SCHEDULE_STATUS", {})}
        write_sheet(workbook, title="期次明细", rows=schedule_rows, value_labels={"status": schedule_status}, columns=[(key, label, True) for key, label in (
            ("inst_no", "合约号"), ("period_no", "期次"), ("due_on", "到期日"), ("due_amount", "应收金额"),
            ("received_amount", "已收金额"), ("waived_amount", "减免金额"), ("status", "状态"))])
        write_sheet(workbook, title="处置记录", rows=disposition_rows, value_labels={"action": {"RECOVER": "回收", "RESELL": "出售"}}, columns=[(key, label, True) for key, label in (
            ("inst_no", "合约号"), ("action", "动作"), ("occurred_on", "日期"), ("related_order_no", "关联订单号"), ("note", "备注"))])
        write_sheet(workbook, title="补充明细", rows=supplement_rows, columns=[(key, label, True) for key, label in (
            ("inst_no", "合约号"), ("category", "类别"), ("field", "项目"), ("value", "内容"))])
        content = xlsx_bytes(workbook)
        meta = {"column_count": sum(bool(visible) for _, _, visible in main_columns)}
    else:
        for row in rows:
            for key in ("installment_form_extra", "installment_schedule", "installment_dispositions"):
                row[key] = readable_value(row[key])
        content, meta = build_list_csv(db, "INSTALLMENT", rows, extra_columns=INSTALLMENT_DETAIL_EXPORT_COLUMNS, readable_values=True)
    record_audit(
        db,
        action=AuditAction.LIST_EXPORT,
        entity_type="list_export",
        entity_id="INSTALLMENT",
        actor=_user.username,
        after={"rows": len(rows), "column_count": meta["column_count"]},
    )
    return file_response(content, f"分期与回款-{date.today().isoformat()}.{'xlsx' if is_workbook else 'csv'}", XLSX_MEDIA_TYPE if is_workbook else CSV_MEDIA_TYPE)
