"""导入运营事件，按稳定事件号恢复平台下架的来源关联。"""
from __future__ import annotations


from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Any
import json
import re

from app.business.shared.recovered_sale import reconcile_resale
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.orders.event_processing.events import post_event
from app.business.orders.event_processing.consignment import post_consignment_operation
from app.core.errors import PermissionDenied, Validation
from app.core.money import to_money
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit

from app.business.orders.importing.parsing.date_values import parse_date_only
from app.business.orders.importing.parsing.event_amounts import parse_event_amount
from app.business.orders.importing.parsing.event_codes import EVENT_CODES, OPERATION_CODES, PORTION_CODES
from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.parsing.parser import ImportTable
from app.business.orders.importing.parsing.detail_records import detail_records
from app.business.orders.importing.references.reference_codes import resolve_pool_code


def _parse_event_row(
    sheet: str, row_number: int, row: dict[str, str], user: CurrentUser, seen: set[str],
) -> tuple[str, str | None, str, Decimal, date, dict[str, Any], bool]:
    """校验单行事件的基础字段、权限与事件号，解析金额和运营详情。"""
    details = {"sheet": sheet, "row": row_number}
    order_no = row.get("订单号", "").strip().upper()
    event_type = EVENT_CODES.get(row.get("动作", "").strip().upper())
    if event_type is None:
        raise Validation("该操作类型须与对应来源凭证一起处理", details=details)
    if not user.can_change_action(event_type):
        raise Validation("无权登记该售出或退款动作", details=details)
    operation_type = OPERATION_CODES.get(row.get("运营动作", "").strip().upper()) if event_type == "OPERATE" else None
    if event_type == "OPERATE" and operation_type is None:
        raise Validation("请填写有效的运营动作", details=details)
    event_no = row.get("事件号", "").strip().upper()
    if not re.fullmatch(re.escape(order_no) + rf"-EV-{event_type}-\d{{2,}}", event_no):
        raise Validation("事件号须与订单号和动作对应", details=details)
    if event_no in seen:
        raise Validation("文件中事件号重复", details=details)
    seen.add(event_no)
    try:
        amount = parse_event_amount(event_type, row.get("金额", ""))
    except Validation as exc:
        raise Validation(exc.message, details=details) from exc
    try:
        raw_date = row.get("动作时间", "").strip()
        occurred = parse_date_only(raw_date)
        extra = json.loads(row.get("运营详情(JSON)") or "{}")
        if not isinstance(extra, dict):
            raise ValueError("not an object")
    except (TypeError, ValueError) as exc:
        raise Validation("运营金额、时间或详情格式无效", details=details) from exc
    finalized = extra.get("sale_cancel_finalized", False)
    if not isinstance(finalized, bool) or (finalized and event_type != "CANCEL"):
        raise Validation("售出取消标记无效", details=details)
    if event_type == "OPERATE" and amount != 0:
        raise Validation("运营事件金额必须为零，请核对来源资料", details=details)
    if event_type == "DELIVER" and amount != 0:
        raise Validation("交付事件金额必须为零", details=details)
    posted = row.get("已过账", "").strip().upper()
    if posted and posted not in {"是", "TRUE", "1"}:
        raise Validation("未过账事件不能作为已确认业务导入", details=details)
    return event_type, operation_type, event_no, amount, occurred, extra, finalized


def _resolve_event_funding_fields(
    session: Session, row: dict[str, str], event_type: str, amount: Decimal, finalized: bool,
    user: CurrentUser, order: Order, events: dict[str, OrderEvent],
    pools_by_code: dict[str, Pool | None], details: dict[str, Any],
) -> tuple[Pool | None, str | None, str | None, OrderEvent | None]:
    """校验资金事件的账户、金额归属、结算方式与退款关联。"""
    pool = None
    portion = None
    sale_mode = None
    offset = None
    if event_type not in {"BUY", "SELL", "CANCEL"}:
        return pool, portion, sale_mode, offset
    portion = PORTION_CODES.get(row.get("金额归属", "").strip().upper())
    if portion is None:
        raise Validation("资金事件须填写金额归属", details=details)
    code = row.get("资金账户编码", "").strip()
    if code not in pools_by_code:
        pools_by_code[code] = resolve_pool_code(session, code)
    pool = pools_by_code[code]
    zero_cancel = event_type == "CANCEL" and amount == 0
    if not zero_cancel and (pool is None or not user.can_see_pool(pool.id)):
        raise Validation("资金账户不存在或无权使用", details=details)
    if zero_cancel and code:
        raise Validation("零退款取消不应填写资金账户", details=details)
    if event_type == "SELL":
        mode = row.get("结算方式", "").strip().upper()
        if mode not in {"", "FULL", "全款"}:
            raise Validation("分期售出须与分期合约一起导入", details=details)
        sale_mode = "FULL"
    if event_type == "CANCEL":
        current_offset = row.get("退款关联事件号", "").strip().upper()
        legacy_offset = row.get("冲销来源事件号", "").strip().upper()
        if current_offset and legacy_offset and current_offset != legacy_offset:
            raise Validation("退款关联事件号与旧版来源事件号不一致", details=details)
        offset_no = current_offset or legacy_offset
        offset = events.get(offset_no)
        if offset is None or offset.order_id != order.id:
            raise Validation("退款关联事件不存在，请先导入原事件", details=details)
        if (zero_cancel or finalized) and offset.event_type != "SELL":
            raise Validation("售出取消必须关联售出事件", details=details)
    return pool, portion, sale_mode, offset


def _resolve_event_extra_and_operators(
    session: Session, row: dict[str, str], event_type: str, extra: dict[str, Any],
    events: dict[str, OrderEvent], order: Order,
    operators_by_name: dict[str, list[int] | None], details: dict[str, Any],
) -> tuple[dict[str, Any], list[int] | None, str | None]:
    """恢复关联上架、交付方向与操作人，并补齐事件详情。"""
    parent_no = row.get("关联上架事件号", "").strip().upper()
    if parent_no:
        parent = events.get(parent_no)
        if parent is None or parent.order_id != order.id or (parent.form_extra or {}).get("operation_type") != "CONSIGNMENT":
            raise Validation("关联上架事件不存在或不属于本订单", details=details)
        extra["consignment_event_id"] = parent.id
    elif extra.get("consignment_event_id") is not None:
        raise Validation("下架资料缺少可核对的关联上架事件号", details=details)
    operator_name = row.get("操作人", "").strip()
    if operator_name not in operators_by_name:
        operators_by_name[operator_name] = resolve_operators(session, operator_name, details)
    operators = operators_by_name[operator_name]
    delivery_direction = None
    if event_type == "DELIVER":
        direction = row.get("交付方向", "").strip().upper() or str(extra.get("delivery_direction") or "").upper()
        delivery_direction = {"BUY": "BUY", "买入": "BUY", "买号": "BUY", "SELL": "SELL", "售出": "SELL", "卖号": "SELL"}.get(direction)
        if not delivery_direction or (extra.get("delivery_direction") and extra["delivery_direction"] != delivery_direction):
            raise Validation("交付方向与详情不一致或未填写", details=details)
        if operators is not None:
            raise Validation("交付事件的操作人资料不能安全恢复，请核对来源", details=details)
    return extra, operators, delivery_direction


def _post_imported_event(
    session: Session, order: Order,
    *, user: CurrentUser, event_type: str, operation_type: str | None, event_no: str,
    amount: Decimal, occurred: date, extra: dict[str, Any], finalized: bool,
    note: str | None, reason: str | None, operators: list[int] | None,
    delivery_direction: str | None, pool: Pool | None, portion: str | None,
    sale_mode: str | None, offset: OrderEvent | None,
    supplied_amounts: defaultdict, deferred: set[str],
    latest_sales: dict[int, int], events: dict[str, OrderEvent],
    details: dict[str, Any],
) -> OrderEvent:
    """按事件类型落库并派生现金流、取消状态与导入延迟标记。"""
    if operation_type == "UNLIST" and extra.get("platform_unlist_scope") == "SYSTEM":
        raise Validation("系统下架须与订单状态及库存来源一同处理", details=details)
    if event_type == "REBATE":
        raise Validation("返点事件须连同来源返点明细导入", details=details)
    kwargs = {"occurred_on": occurred, "actor": user.username, "note": note, "reason": reason,
              "operator_user_ids": operators, "form_extra": extra, "user": user}
    if operation_type in {"CONSIGNMENT", "UNLIST"}:
        added, _ = post_consignment_operation(session, order.id, operation_type=operation_type, **kwargs)
    elif event_type == "DELIVER":
        added, _ = post_event(session, order.id, event_type=event_type, delivery_direction=delivery_direction,
                              bound_phone=extra.get("bound_phone"), bound_phone_owner=extra.get("bound_phone_owner"), **kwargs)
    elif event_type in {"BUY", "SELL", "CANCEL"}:
        # 同批资金在事件之后落库，先用文件明细的合计校验退款，落库前再逐笔核对。
        dg_sale = order.order_type == "DG" and event_type == "SELL"
        defer_flow = amount > 0 and (event_no in supplied_amounts or (dg_sale and portion == "GROSS"))
        if event_type == "CANCEL" and offset.event_no in deferred and order.order_type == "DG":
            kwargs["imported_commission"] = supplied_amounts[offset.event_no]
        added, _ = post_event(session, order.id, event_type=event_type, amount=amount,
                              portion=portion, pool_id=pool.id if pool is not None else None, sale_mode=sale_mode,
                              offset_event_id=offset.id if offset is not None else None,
                              historical_import=True, historical_cashflows_supplied=defer_flow,
                              allow_zero_sale_cancel=event_type == "CANCEL" and amount == 0, **kwargs)
        if event_type == "CANCEL" and (amount == 0 or finalized):
            latest_sale = latest_sales.get(order.id)
            if offset.id != latest_sale or order.status not in {"COMPLETED", "ACTIVE"}:
                raise Validation("售出取消必须关联当前售出事件", details=details)
            account = session.get(Account, order.account_id) if order.account_id else None
            if order.status == "COMPLETED":
                before = {"order_status": order.status, "account_status": account.status if account else None}
                order.status = transition(ORDER_TRANSITIONS, order.status, "CANCEL_SELL", entity="订单")
                order.updated_by = user.username
                if account is not None:
                    account.status = transition(ACCOUNT_TRANSITIONS, account.status, "CANCEL_SELL", entity="账号")
                    account.updated_by = user.username
                reconcile_resale(session, order, user.username)
                record_audit(session, action="ORDER_CANCEL", entity_type="sale_cancel", entity_id=order.order_no,
                             actor=user.username, before=before,
                             after={"order_status": order.status, "account_status": account.status if account else None}, reason=reason)
        if defer_flow:
            deferred.add(event_no)
    else:
        added, _ = post_event(session, order.id, event_type="OPERATE", operation_type=operation_type, **kwargs)
    if added.event_no != event_no:
        raise Validation("事件号与当前订单编号顺序不一致", details=details)
    if event_type == "SELL" and added.is_posted:
        latest_sales[order.id] = added.id
    events[event_no] = added
    return added


def import_events(
    session: Session, tables: dict[str, ImportTable], records: list[dict[str, str]],
    actions: dict[str, str], user: CurrentUser, *, include_cashflows: bool = False,
) -> tuple[int, int, set[str]]:
    if not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("当前角色无权登记订单操作")
    rows = detail_records(tables, records, actions, section="events", label="操作明细")
    supplied_amounts = defaultdict(Decimal)
    if include_cashflows:
        for sheet, row_number, row in detail_records(tables, records, actions, section="cashflows", label="资金明细"):
            if row.get("来源类型", "").strip().upper() == "ORDER_EVENT":
                try:
                    supplied_amounts[row.get("来源编号", "").strip().upper()] += to_money(row.get("金额", ""))
                except ValueError as exc:
                    raise Validation("资金明细金额无效", details={"sheet": sheet, "row": row_number}) from exc
    for sheet, row_number, row in rows:
        sequence = row.get("事件顺序", "").strip()
        if sequence and not sequence.isdigit():
            raise Validation("事件顺序须为非负整数", details={"sheet": sheet, "row": row_number})
    rows.sort(key=lambda item: (item[2].get("订单号", "").strip().upper(),
                                int(item[2].get("事件顺序", "").strip() or item[1])))
    order_numbers = {row.get("订单号", "").strip().upper() for _, _, row in rows}
    orders = {order.order_no: order for order in session.scalars(select(Order).where(
        Order.order_no.in_(order_numbers)
    ).order_by(Order.id).with_for_update().execution_options(populate_existing=True)).all()}
    references = {
        value for _, _, row in rows
        for key in ("事件号", "退款关联事件号", "冲销来源事件号", "关联上架事件号")
        if (value := row.get(key, "").strip().upper())
    }
    events = {event.event_no: event for event in session.scalars(
        select(OrderEvent).where(OrderEvent.event_no.in_(references))
    )} if references else {}
    cancel_orders = {orders[number].id for _, _, row in rows
                     if EVENT_CODES.get(row.get("动作", "").strip().upper()) == "CANCEL"
                     and (number := row.get("订单号", "").strip().upper()) in orders}
    latest_sales = {oid: eid for oid, eid in session.execute(
        select(OrderEvent.order_id, func.max(OrderEvent.id)).where(
            OrderEvent.order_id.in_(cancel_orders), OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
        ).group_by(OrderEvent.order_id)
    )} if cancel_orders else {}
    pools_by_code: dict[str, Pool | None] = {}
    operators_by_name: dict[str, list[int] | None] = {}
    seen: set[str] = set()
    deferred: set[str] = set()
    created = matched = 0
    for sheet, row_number, row in rows:
        details = {"sheet": sheet, "row": row_number}
        order = orders.get(row.get("订单号", "").strip().upper())
        if order is None:
            raise Validation("操作明细的订单不存在或未导入", details=details)
        event_type, operation_type, event_no, amount, occurred, extra, finalized = _parse_event_row(
            sheet, row_number, row, user, seen,
        )
        pool, portion, sale_mode, offset = _resolve_event_funding_fields(
            session, row, event_type, amount, finalized, user, order, events, pools_by_code, details,
        )
        extra, operators, delivery_direction = _resolve_event_extra_and_operators(
            session, row, event_type, extra, events, order, operators_by_name, details,
        )
        note = row.get("备注", "").strip() or None
        reason = row.get("原因", "").strip() or None
        existing = events.get(event_no)
        expected_extra = {**extra}
        if operation_type is not None:
            expected_extra["operation_type"] = operation_type
        if sale_mode is not None:
            expected_extra["sale_mode"] = sale_mode
        if delivery_direction is not None:
            expected_extra["delivery_direction"] = delivery_direction
        if existing is not None:
            if (existing.order_id != order.id or existing.event_type != event_type or not existing.is_posted
                    or existing.occurred_on != occurred or to_money(existing.amount) != amount
                    or (existing.form_extra or {}) != expected_extra or (note is not None and existing.note != note)
                    or (reason is not None and existing.reason != reason)
                    or (offset is not None and existing.offset_event_id != offset.id)
                    or (pool is not None and existing.pool_id != pool.id) or (portion is not None and existing.portion != portion)
                    or (operators is not None and existing.operator_user_ids != operators)):
                raise Validation("已有事件与文件内容不一致，请通过订单详情核对", details=details)
            if event_type == "REBATE" and (row.get("来源类型", "").strip().upper() != "REBATE"
                    or row.get("来源编号", "").strip().upper() != existing.source_id):
                raise Validation("返点事件与来源返点单不一致", details=details)
            matched += 1
            continue
        _post_imported_event(
            session, order,
            user=user, event_type=event_type, operation_type=operation_type, event_no=event_no,
            amount=amount, occurred=occurred, extra=extra, finalized=finalized,
            note=note, reason=reason, operators=operators, delivery_direction=delivery_direction,
            pool=pool, portion=portion, sale_mode=sale_mode, offset=offset,
            supplied_amounts=supplied_amounts, deferred=deferred,
            latest_sales=latest_sales, events=events, details=details,
        )
        created += 1
    return created, matched, deferred
