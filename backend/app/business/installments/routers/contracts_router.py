"""installments.router：分期合约、收款、交付与逾期标记（HS-01-06）。"""
from __future__ import annotations

from datetime import date
import json
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Request, Response
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.shared.audit import record_audit
from app.shared.game_references import game_reference_labels
from app.shared.scope import owner_scope_filter
from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.shared.order_access import get_order
from app.core.database import get_db
from app.core.schemas import PageOut
from app.core.errors import NotFound, PermissionDenied
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_FINANCE_READ,
    PERM_ORDER_CREATE,
    PERM_ORDER_EVENT_POST,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.enums import AuditAction, OrderType
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import Cashflow
from app.business.installments import schemas
from app.business.installments import create as inst_create
from app.business.installments.create_details.plan import sale_installment_plan
from app.business.installments import queries as inst_queries
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.events import post_event as orders_post_event
from app.business.shared.operations.sale import apply_sale_details, sale_form_context
from app.settings.lists.services import configs, labels as list_labels
from app.settings.lists.export import build_list_csv
from app.settings.lists.export_values import detail_json, inject_custom_columns, readable_details, readable_value
from app.settings.lists.scopes import UI_ONLY_KEYS
from app.settings.lists.file_response import CSV_MEDIA_TYPE, XLSX_MEDIA_TYPE, file_response
from app.settings.lists.xlsx import new_workbook, write_sheet, xlsx_bytes
from app.core.actor import actor_name as _actor


router = APIRouter(tags=["HS-01 分期合约"])

read_access = require_permissions(PERM_ORDER_CREATE, PERM_FINANCE_READ, require_all=False)
manage = require_permissions(PERM_ORDER_CREATE)

from ._router_shared import _installment_output, _installment_outputs, INSTALLMENT_DETAIL_EXPORT_COLUMNS

@router.get("/installments", response_model=PageOut[schemas.InstallmentOut])
def list_installments_page(
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    limit: int = Query(default=10, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    sort_desc: bool = Query(default=True),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> PageOut[schemas.InstallmentOut]:
    filters = dict(status=status, order_id=order_id, contract_type=contract_type,
                   trade_date_from=trade_date_from, trade_date_to=trade_date_to, user=_user)
    items = inst_queries.list_installments(db, **filters, limit=limit, offset=offset, sort_desc=sort_desc)
    return PageOut(items=_installment_outputs(db, items, include_details=True),
                   total=inst_queries.count_installments(db, **filters), limit=limit, offset=offset)

@router.get("/installments/totals", response_model=schemas.InstallmentTotalsOut)
def installment_totals(
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> schemas.InstallmentTotalsOut:
    """分期台合计：与 `/installments` 同一套筛选条件（含 contract_type），Decimal 聚合，前端不再 reduce。"""
    return schemas.InstallmentTotalsOut.model_validate(
        inst_queries.installment_totals(
            db,
            status=status,
            order_id=order_id,
            contract_type=contract_type,
            trade_date_from=trade_date_from,
            trade_date_to=trade_date_to,
            user=_user,
        )
    )

@router.post("/installments/plan", response_model=schemas.SaleInstallmentPlanOut)
def preview_sale_installment_plan(
    payload: schemas.SaleInstallmentPlanIn,
    _user: CurrentUser = manage,
) -> schemas.SaleInstallmentPlanOut:
    """计算库存售出的分期金额；前端只展示该服务端结果。"""
    return schemas.SaleInstallmentPlanOut.model_validate(
        sale_installment_plan(**payload.model_dump())
    )

@router.get("/installments/export.csv")
@router.get("/installments/export.xlsx")
def export_installments_csv(
    request: Request,
    status: str | None = Query(default=None),
    order_id: int | None = Query(default=None),
    contract_type: str | None = Query(default=None),
    trade_date_from: date | None = Query(default=None),
    trade_date_to: date | None = Query(default=None),
    sort_desc: bool = Query(default=False),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> Response:
    """分期与回款按可见列导出 CSV：同 /installments 口径，天然全量。"""
    items = inst_queries.list_installments(
        db,
        status=status,
        order_id=order_id,
        contract_type=contract_type,
        trade_date_from=trade_date_from,
        trade_date_to=trade_date_to,
        sort_desc=sort_desc,
        user=_user,
    )
    outputs = _installment_outputs(db, items, include_details=True)
    rows = [output.model_dump(mode="python") for output in outputs]
    value_labels = list_labels.get_value_labels(db, "INSTALLMENT")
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
        row["receivable"] = output.total_receivable
        row["bad_debt"] = output.bad_debt_amount
        row["status"] = contract_status.get("ACTIVE" if output.status == "PENDING" else output.status, output.status)
        # 列表列注册表里「剩余」的列 key 是 remaining，而响应字段是 remaining_receivable；
        # 直接读取输出模型的计算字段，保证导出与列表接口使用同一服务端口径。
        row["remaining"] = output.remaining_receivable
        row["installment_note"] = row.get("note")
        row["installment_delivered_on"] = row.get("delivered_on")
        row["installment_first_due_on"] = row.get("first_due_on")
        row["installment_form_extra"] = detail_json(row.get("form_extra") or {}, value_labels)
        row["installment_schedule"] = detail_json(
            [item.model_copy(update={"available_actions": []}).model_dump(mode="json") for item in output.schedules],
            value_labels,
        )
        row["installment_dispositions"] = detail_json(
            [item.model_dump(mode="json") for item in output.dispositions],
            value_labels,
        )
    is_workbook = request.url.path.endswith(".xlsx")
    if is_workbook:
        config = configs.get_config(db, "INSTALLMENT")
        main_columns = [(col["key"], col["label"], col["is_visible"]) for col in config["columns"] if col["key"] not in UI_ONLY_KEYS]
        main_columns.extend(column for column in INSTALLMENT_DETAIL_EXPORT_COLUMNS[:-2] if column[0] != "installment_form_extra")
        supplement_rows = []
        for row in rows:
            value = json.loads(row["installment_form_extra"])
            supplement_rows.extend({"inst_no": row["inst_no"], "category": "操作扩展字段", "field": field, "value": item} for field, item in readable_details(value))
        schedule_rows = [{"inst_no": output.inst_no, **schedule.model_dump(mode="python")} for output in outputs for schedule in output.schedules]
        disposition_rows = [{"inst_no": output.inst_no, **disposition.model_dump(mode="python")} for output in outputs for disposition in output.dispositions]
        related_ids = {row["related_order_id"] for row in disposition_rows if row["related_order_id"] is not None}
        related_query = select(Order.id, Order.order_no).where(Order.id.in_(related_ids))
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
                row[key] = readable_value(json.loads(row[key]))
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

@router.post("/installments/stock-sale", response_model=schemas.InstallmentOut, status_code=201)
def create_stock_sale(
    payload: schemas.StockSaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = manage,
    idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
) -> schemas.InstallmentOut:
    """售出、建立合约与首付款在同一个请求事务中完成。"""
    if not (user.has(PERM_ORDER_EVENT_POST) or user.has(PERM_FINANCE_ORDER_EVENT_POST)):
        raise PermissionDenied("当前角色无权登记售出及分期收款")
    get_order(db, payload.order_id, user)
    if idempotency_key is not None and payload.down_payment > 0 and payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{payload.order_id}/installment-stock-sale", key=idempotency_key, payload=payload)
    if replay is not None:
        if payload.down_payment > 0:
            flow = db.scalar(select(Cashflow).where(
                Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == replay["inst_no"],
                Cashflow.category == "INSTALLMENT_PAYMENT",
            ).order_by(Cashflow.id.asc()).limit(1))
            if flow is None or not user.can_see_pool(flow.pool_id):
                raise NotFound("资金流水不存在")
        return schemas.InstallmentOut.model_validate(replay)
    apply_sale_details(db, payload.order_id, customer_input=payload.customer_input,
                       delivery_form_extra=payload.delivery_form_extra, user=user)
    field_context = sale_form_context(payload.customer_input, payload.delivery_form_extra)
    field_context.update({
        "pool_id": payload.pool_id, "down_payment": payload.down_payment, "service_fee": payload.service_fee,
        "periods": payload.periods, "per_period_service_fee": payload.per_period_service_fee,
        "per_period": payload.per_period, "note": payload.note,
    })
    orders_post_event(
        db, payload.order_id, event_type="SELL", sale_mode="INSTALLMENT",
        amount=payload.principal, occurred_on=payload.paid_on, actor=_actor(user),
        portion="PROFIT", operator_user_ids=payload.operator_user_ids, note=payload.note,
        bound_phone=(payload.delivery_form_extra or {}).get("bound_phone"),
        bound_phone_owner=(payload.delivery_form_extra or {}).get("bound_phone_owner"),
        form_extra=payload.form_extra, form_extra_context=field_context, user=user,
    )
    item = inst_create.create_installment(
        db, order_id=payload.order_id, contract_type="STOCK_SALE", principal=payload.principal,
        down_payment=payload.down_payment, service_fee=payload.service_fee, periods=payload.periods,
        per_period_service_fee=payload.per_period_service_fee, per_period=payload.per_period,
        adjust_final_period=payload.adjust_final_period, first_due_on=payload.first_due_on,
        actor=_actor(user), user=user, note=payload.note,
        schedule=[entry.model_dump() for entry in payload.schedule] if payload.schedule else None,
        operator_user_ids=payload.operator_user_ids,
    )
    if payload.down_payment > 0:
        inst_pay(db, item.id, amount=payload.down_payment, paid_on=payload.paid_on, period_no=0,
                 pool_id=payload.pool_id, actor=_actor(user), operator_user_ids=payload.operator_user_ids,
                 validate_form_fields=False, user=user)
    result = _installment_output(db, item)
    complete_idempotency(record, result)
    return result


@router.post("/installments", response_model=schemas.InstallmentOut, status_code=201)
def create_installment(
    payload: schemas.InstallmentCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage,
) -> schemas.InstallmentOut:
    item = inst_create.create_installment(
        db,
        order_id=payload.order_id,
        contract_type=payload.contract_type,
        principal=payload.principal,
        down_payment=payload.down_payment,
        service_fee=payload.service_fee,
        periods=payload.periods,
        per_period_service_fee=payload.per_period_service_fee,
        per_period=payload.per_period,
        adjust_final_period=payload.adjust_final_period,
        first_due_on=payload.first_due_on,
        actor=_actor(user),
        user=user,
        note=payload.note,
        schedule=[item.model_dump() for item in payload.schedule] if payload.schedule else None,
        operator_user_ids=payload.operator_user_ids,
    )
    return _installment_output(db, item)

__all__ = ["router"]
