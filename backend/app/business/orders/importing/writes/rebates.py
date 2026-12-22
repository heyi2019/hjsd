"""返点明细导入：以返点单号去重，通过返点服务同步事件与流水。"""
from __future__ import annotations

import json
from collections import defaultdict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.collaboration import create_rebate, update_rebate
from app.core.errors import PermissionDenied, Validation
from app.core.money import to_money
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.shared.orders.rebate_links import active_rebate_filter

from app.business.orders.importing.parsing.date_values import parse_date_only, parse_optional_local_time
from app.business.orders.importing.parsing.parser import ImportTable
from app.business.orders.importing.parsing.detail_records import detail_records
from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.references.reference_codes import resolve_pool_code

_TYPE = {"BUY": "BUY", "SELL": "SELL", "买号返点": "BUY", "卖号返点": "SELL"}
_STATUS = {"": "ACTIVE", "ACTIVE": "ACTIVE", "有效": "ACTIVE", "REVERSED": "REVERSED", "已撤销": "REVERSED"}


def import_rebates(
    session: Session, tables: dict[str, ImportTable], records: list[dict[str, str]],
    actions: dict[str, str], user: CurrentUser, *, include_events: bool = False, include_cashflows: bool = False,
) -> tuple[int, int]:
    if not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("当前角色无权登记或更新返点")
    rows = sorted(detail_records(tables, records, actions, section="rebates", label="返点明细"),
                  key=lambda item: (item[2].get("订单号", ""), item[2].get("返点单号", "")))
    source_events: dict[str, tuple[str, int, dict[str, str]]] = {}
    if include_events:
        for sheet, row_number, event in detail_records(tables, records, actions, section="events", label="操作明细"):
            if event.get("来源类型", "").strip().upper() != "REBATE":
                continue
            source_id = event.get("来源编号", "").strip().upper()
            if not source_id or source_id in source_events:
                raise Validation("返点事件的来源编号缺失或重复", details={"sheet": sheet, "row": row_number})
            source_events[source_id] = (sheet, row_number, event)
    source_cashflows: dict[tuple[str, str, str], list[dict[str, str]]] = defaultdict(list)
    if include_cashflows:
        for _, _, flow in detail_records(tables, records, actions, section="cashflows", label="资金明细"):
            key = tuple(flow.get(field, "").strip().upper() for field in ("订单号", "来源类型", "来源编号"))
            source_cashflows[key].append(flow)
    order_numbers = {row.get("订单号", "").strip().upper() for _, _, row in rows}
    orders = {order.order_no: order for order in session.scalars(
        select(Order).where(Order.order_no.in_(order_numbers)).order_by(Order.id)
        .with_for_update().execution_options(populate_existing=True)
    ).all()} if order_numbers else {}
    rebate_numbers = {row.get("返点单号", "").strip().upper() for _, _, row in rows}
    existing_rebates = {rebate.rebate_no: (rebate, active) for rebate, active in session.execute(
        select(RebateRecord, active_rebate_filter()).where(RebateRecord.rebate_no.in_(rebate_numbers))
    ).all()} if rebate_numbers else {}
    existing_flows: dict[tuple[int, str], list[Cashflow]] = defaultdict(list)
    event_times = {}
    if existing_rebates:
        for order_id, rebate_no, flow, event_time in session.execute(
            select(OrderEvent.order_id, OrderEvent.source_id, Cashflow, func.coalesce(OrderEvent.posted_at, OrderEvent.created_at))
            .join(Cashflow, OrderEvent.event_no == Cashflow.source_id)
            .where(OrderEvent.order_id.in_([order.id for order in orders.values()]),
                   OrderEvent.source_type == "REBATE", OrderEvent.source_id.in_(existing_rebates),
                   Cashflow.source_type == "ORDER_EVENT")
        ):
            existing_flows[(order_id, rebate_no)].append(flow)
            event_times[(order_id, rebate_no)] = event_time
    seen: set[str] = set()
    pools_by_code: dict[str, Pool | None] = {}
    operators_by_name: dict[str, list[int] | None] = {}
    created = updated = 0
    for sheet, row_number, row in rows:
        order_no = row.get("订单号", "").strip().upper()
        order = orders.get(order_no)
        if order is None:
            raise Validation("返点的订单不存在或未导入", details={"sheet": sheet, "row": row_number})
        number = row.get("返点单号", "").strip().upper()
        prefix = f"{order_no}-RB"
        suffix = number[len(prefix):] if number.startswith(prefix) else ""
        # 与 r"^<order_no>-RB\d{2,}$" 等价，避免逐行构造正则（isdecimal 与 \d 均匹配 Unicode 十进制数字）。
        if len(suffix) < 2 or not suffix.isdecimal():
            raise Validation("返点单号须与订单号对应", details={"sheet": sheet, "row": row_number})
        if number in seen:
            raise Validation("文件中返点单号重复", details={"sheet": sheet, "row": row_number})
        seen.add(number)
        rebate_type = _TYPE.get(row.get("返点类型", "").strip().upper())
        if rebate_type is None:
            raise Validation("返点类型须为买号返点或卖号返点", details={"sheet": sheet, "row": row_number})
        status = _STATUS.get(row.get("返点状态", "").strip().upper())
        if status is None:
            raise Validation("返点状态无效", details={"sheet": sheet, "row": row_number})
        if status == "REVERSED":
            event_info = source_events.get(number)
            if not include_events or not include_cashflows or event_info is None:
                raise Validation("已撤销返点必须连同操作和资金明细一起导入", details={"sheet": sheet, "row": row_number})
            event_no = event_info[2].get("事件号", "").strip().upper()
            flows = source_cashflows.get((order_no, "ORDER_EVENT", event_no), [])
            original_no = flows[0].get("流水号", "").strip().upper() if len(flows) == 1 else ""
            reversals = source_cashflows.get((order_no, "REVERSAL", original_no), []) if len(flows) == 1 else []
            if len(flows) != 1 or len(reversals) != 1:
                raise Validation("已撤销返点缺少唯一的原收入及冲销流水", details={"sheet": sheet, "row": row_number})
            raise Validation("冲销已下线，请先移除已撤销返点及其关联流水", details={"sheet": sheet, "row": row_number})
        try:
            amount = to_money(row.get("返点金额", ""))
            raw_date = row.get("收到日期", "").strip()
            collected = parse_date_only(raw_date)
            raw_time = row.get("返点时间", "").strip()
            collected_at = parse_optional_local_time(raw_time, collected)
        except ValueError as exc:
            raise Validation("返点金额或收到日期无效", details={"sheet": sheet, "row": row_number}) from exc
        code = row.get("资金账户编码", "").strip()
        if code not in pools_by_code:
            pools_by_code[code] = resolve_pool_code(session, code)
        pool = pools_by_code[code]
        if code and (pool is None or not user.can_see_pool(pool.id)):
            raise Validation("资金账户不存在或无权使用", details={"sheet": sheet, "row": row_number})
        existing, active = existing_rebates.get(number, (None, False))
        note = row.get("备注", "").strip() or None
        channel = row.get("渠道", "").strip() or None
        if existing is not None:
            if existing.source_order_id != order.id or existing.rebate_type != rebate_type or (channel and channel != existing.channel):
                raise Validation("返点单号对应的订单、类型或渠道不一致", details={"sheet": sheet, "row": row_number})
            flows = existing_flows.get((order.id, number), [])
            if len(flows) != 1 or not user.can_see_pool(flows[0].pool_id) or (pool is not None and pool.id != flows[0].pool_id):
                raise Validation("返点关联资金账户不明确或无权修改", details={"sheet": sheet, "row": row_number})
            if not active:
                if status != "REVERSED" or existing.amount != amount or existing.collected_on != collected or (note is not None and note != existing.note):
                    raise Validation("已撤销返点与文件内容不一致，不能恢复或修改", details={"sheet": sheet, "row": row_number})
                if collected_at is not None:
                    event_at = event_times[(order.id, number)].replace(
                        year=collected.year, month=collected.month, day=collected.day,
                    )
                    if event_at != collected_at:
                        raise Validation("已撤销返点时间与文件内容不一致", details={"sheet": sheet, "row": row_number})
                updated += 1
                continue
            changes = {"amount": amount, "collected_on": collected}
            if collected_at is not None:
                changes["collected_at"] = collected_at
            if note is not None:
                changes["note"] = note
            update_rebate(session, existing.id, actor=user.username, user=user, **changes)
            updated += 1
        else:
            if pool is None:
                raise Validation("新返点必须填写资金账户编码", details={"sheet": sheet, "row": row_number})
            event_info = source_events.get(number)
            operators = None
            extra = None
            if event_info is not None:
                event_sheet, event_row, event = event_info
                location = {"sheet": event_sheet, "row": event_row}
                try:
                    extra = json.loads(event.get("运营详情(JSON)") or "{}")
                    if not isinstance(extra, dict):
                        raise ValueError("not an object")
                except (ValueError, TypeError) as exc:
                    raise Validation("返点事件详情格式无效", details=location) from exc
                if extra.pop("rebate_type", rebate_type) != rebate_type:
                    raise Validation("返点事件与返点类型不一致", details=location)
                operator_name = event.get("操作人", "").strip()
                if operator_name not in operators_by_name:
                    operators_by_name[operator_name] = resolve_operators(session, operator_name, location)
                operators = operators_by_name[operator_name]
            added = create_rebate(session, source_order_id=order.id, amount=amount, collected_on=collected,
                                  rebate_type=rebate_type, channel=channel, note=note, pool_id=pool.id,
                                  actor=user.username, user=user, operator_user_ids=operators, form_extra=extra)
            if added.rebate_no != number:
                raise Validation("返点单号与当前订单编号顺序不一致", details={"sheet": sheet, "row": row_number})
            if collected_at is not None:
                update_rebate(session, added.id, actor=user.username, user=user, collected_at=collected_at)
            created += 1
    return created, updated
