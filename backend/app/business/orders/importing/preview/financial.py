"""订单导入的操作、资金与返点明细预检。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order

from app.business.orders.importing.parsing.cashflow_codes import cashflow_source_error, direction_for_cashflow_number, parse_cashflow_values
from app.business.orders.importing.parsing.date_values import parse_date_only, parse_optional_local_time
from app.business.orders.importing.parsing.detail_records import CSV_DETAIL_FIELDS, detail_records
from app.business.orders.importing.parsing.event_amounts import parse_event_values
from app.business.orders.importing.parsing.event_funding import event_cashflow_totals
from app.business.orders.importing.parsing.event_codes import EVENT_CODES
from app.business.orders.importing.parsing.parser import ImportTable
from ..parsing.rebate_values import parse_rebate_identity, parse_rebate_receipt
from .details import SECTION_LABELS


def _original_expenses(session: Session, rows: list[tuple[str, int, dict[str, str]]]) -> dict:
    """建单费用仅允许在原订单上核对，按批次读取以免反复查询。"""
    numbers = {row.get("流水号", "").strip().upper() for _, _, row in rows
               if row.get("来源类型", "").strip().upper() == "ORDER"}
    if not numbers:
        return {}
    return {flow.flow_no: (order_no, code, flow) for flow, order_no, code in session.execute(
        select(Cashflow, Order.order_no, Pool.code).join(Order, Order.id == Cashflow.order_id)
        .join(Pool, Pool.id == Cashflow.pool_id).where(
            Cashflow.flow_no.in_(numbers), Cashflow.source_type == "ORDER", Cashflow.source_id == Order.order_no,
            Cashflow.direction == "OUT", Cashflow.deleted_at.is_(None),
        )
    )}


def validate_financial_details(
    session: Session,
    user: CurrentUser,
    tables: dict[str, ImportTable],
    records: list[dict],
    sections: set[str],
    actions: dict,
    detail_errors: list[dict],
) -> None:
    """校验操作和资金明细是否保留可追溯的来源凭证。"""
    pools = None
    sections_read = {}
    for name in ("events", "cashflows", "rebates"):
        if name not in sections or any(error["sheet"] == SECTION_LABELS[name] for error in detail_errors):
            continue
        try:
            detail_rows = detail_records(tables, records, actions, section=name, label=SECTION_LABELS[name])
        except Validation as exc:
            detail_errors.append({"sheet": exc.details.get("sheet", SECTION_LABELS[name]),
                                  "row": exc.details.get("row"), "message": exc.message})
            continue
        sections_read[name] = detail_rows
        if not user.has(PERM_ORDER_EVENT_POST):
            detail_errors.append({"sheet": SECTION_LABELS[name], "message": "当前角色无权登记订单操作明细"})
            continue
        if pools is None:
            pools = {code for code, pool_id in session.execute(select(Pool.code, Pool.id)) if user.can_see_pool(pool_id)}
        expenses = _original_expenses(session, detail_rows) if name == "cashflows" else {}
        for sheet, row_number, item in detail_rows:
            code = item.get("资金账户编码", "").strip()
            if (name == "cashflows" or code) and code not in pools:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": "资金账户不存在或无权使用"})
            if name in tables:
                old_column, current_column = CSV_DETAIL_FIELDS[name]
                if item.get(old_column, "").strip():
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": f"{old_column}不是此表的字段，请使用{current_column}"})
            if name == "rebates":
                try:
                    _, _, status = parse_rebate_identity(item, sheet, row_number)
                    if status == "REVERSED":
                        raise Validation("冲销已下线，请先移除已撤销返点及其关联流水")
                except Validation as exc:
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": exc.message})
                # 同一行的标识异常不能遮住日期和时间错误。
                try:
                    parse_rebate_receipt(item, sheet, row_number)
                except Validation as exc:
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": exc.message})
                continue
            date_column = "动作时间" if name == "events" else "时间"
            parsed_date = None
            try:
                parsed_date = parse_date_only(item.get(date_column, ""))
            except ValueError:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": f"{date_column}须填写有效日期，不能包含时间"})
            else:
                if name == "cashflows":
                    try:
                        parse_optional_local_time(item.get("创建时间", ""), parsed_date)
                    except ValueError:
                        detail_errors.append({"sheet": sheet, "row": row_number, "message": "创建时间须与业务日期一致且不能包含时区"})
            if name == "events" and item.get("动作", "").strip().upper() not in EVENT_CODES:
                detail_errors.append({"sheet": sheet, "row": row_number, "message": "该操作类型须与对应来源凭证一起处理"})
            if name == "events":
                event_type = EVENT_CODES.get(item.get("动作", "").strip().upper())
                if event_type and not user.can_change_action(event_type):
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": "无权登记该售出或退款动作"})
                if event_type in {"BUY", "SELL", "CANCEL", "OPERATE"}:
                    try:
                        amount, _, _ = parse_event_values(event_type, item)
                        if event_type == "CANCEL" and amount == 0:
                            if code:
                                detail_errors.append({"sheet": sheet, "row": row_number, "message": "零退款取消不应填写资金账户"})
                        elif event_type != "OPERATE" and not code:
                            detail_errors.append({"sheet": sheet, "row": row_number, "message": "资金账户不存在或无权使用"})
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
                    source = item.get("来源类型", "").strip().upper()
                    category, attribute, amount = parse_cashflow_values(item, source)
                    if source == "ORDER":
                        number = item.get("流水号", "").strip().upper()
                        order_no = item.get("订单号", "").strip().upper()
                        original = expenses.get(number)
                        if (not original or original[:2] != (order_no, code) or code not in pools
                                or item.get("来源编号", "").strip().upper() != order_no
                                or (category, attribute, amount) != (original[2].category, original[2].accounting_attribute, original[2].amount)
                                or original[2].occurred_on != parsed_date):
                            raise Validation("建单费用须匹配本订单原始支出，不能新增或改挂")
                    if source == "ORDER_EVENT" and not user.can_change_action(category):
                        detail_errors.append({"sheet": sheet, "row": row_number, "message": "无权登记该售出或退款流水"})
                except Validation as exc:
                    detail_errors.append({"sheet": sheet, "row": row_number, "message": exc.message})
    if not detail_errors and "events" in sections_read and "cashflows" in sections_read:
        try:
            event_cashflow_totals(sections_read["events"], sections_read["cashflows"])
        except Validation as exc:
            detail_errors.append({**exc.details, "message": exc.message})
