"""导入订单手工资金明细；来源业务流水须与来源凭证一起处理。"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime
from decimal import Decimal
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.collaboration import create_cashflow
from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST
from app.domain.cashflow_attributes import accounting_attribute_for_order_event
from app.domain.enums import SequenceKey
from app.domain.foundation import DocumentSequence, Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.field_definitions.pools import assert_pool_usable
from app.business.shared.cancellation.cancellation_model import cancellation_direction_for_offset_type

from app.business.orders.importing.parsing.cashflow_codes import cashflow_source_error, direction_for_cashflow_number, parse_cashflow_values
from app.business.orders.importing.parsing.date_values import parse_date_only, parse_optional_local_time
from app.business.orders.importing.parsing.parser import ImportTable
from app.business.orders.importing.parsing.detail_records import detail_records
from app.business.orders.importing.references.operator_reference import resolve_operators
from app.business.orders.importing.references.reference_codes import resolve_pool_code


class PreparedCashflow(NamedTuple):
    details: dict[str, object]
    order: Order
    pool: Pool
    number: str
    direction: str
    category: str
    attribute: str
    amount: Decimal
    occurred: date
    note: str | None
    source: str
    source_id: str
    operators: list[int] | None
    created_at: datetime | None
    reason: str


def _prepare_cashflow_rows(
    session: Session, rows: list[tuple[str, int, dict[str, str]]], user: CurrentUser,
    orders: dict[str, Order], seen: set[str], entry_sources: dict[str, str | None],
    pools_by_code: dict[str, Pool | None], operators_by_name: dict[str, list[int] | None],
) -> list[PreparedCashflow]:
    """逐行校验资金明细并解析为待落库对象。"""
    prepared: list[PreparedCashflow] = []
    for sheet, row_number, row in rows:
        details = {"sheet": sheet, "row": row_number}
        order_no = row.get("订单号", "").strip().upper()
        order = orders.get(order_no)
        if order is None:
            raise Validation("资金明细的订单不存在或未导入", details=details)
        number = row.get("流水号", "").strip().upper()
        direction = direction_for_cashflow_number(row.get("方向", ""), number)
        if direction is None:
            raise Validation("流水号须与收入或支出方向对应", details=details)
        if number in seen:
            raise Validation("文件中流水号重复", details=details)
        seen.add(number)
        source = row.get("来源类型", "").strip().upper()
        if source == "REVERSAL":
            raise Validation("冲销已下线，请先移除冲销流水及对应误登记", details=details)
        source_id = row.get("来源编号", "").strip().upper()
        entry_source = row.get("登记入口", "").strip().upper() or None
        source_error = cashflow_source_error(source, source_id, entry_source)
        if source_error:
            raise Validation(source_error, details=details)
        entry_sources[number] = entry_source
        try:
            category, attribute, amount = parse_cashflow_values(row, source)
        except Validation as exc:
            raise Validation(exc.message, details=details) from exc
        if source == "ORDER_EVENT" and not user.can_change_action(category):
            raise Validation("无权登记该售出或退款流水", details=details)
        try:
            raw_date = row.get("时间", "").strip()
            occurred = parse_date_only(raw_date)
            raw_created = row.get("创建时间", "").strip()
            created_at = parse_optional_local_time(raw_created, occurred)
        except ValueError as exc:
            raise Validation("资金金额或日期无效", details=details) from exc
        code = row.get("资金账户编码", "").strip()
        if code not in pools_by_code:
            pools_by_code[code] = resolve_pool_code(session, code)
        pool = pools_by_code[code]
        if pool is None or not user.can_see_pool(pool.id):
            raise Validation("资金账户不存在或无权使用", details=details)
        operator_name = row.get("操作人", "").strip()
        if operator_name not in operators_by_name:
            operators_by_name[operator_name] = resolve_operators(session, operator_name, details)
        operators = operators_by_name[operator_name]
        prepared.append(PreparedCashflow(
            details=details, order=order, pool=pool, number=number, direction=direction,
            category=category, attribute=attribute, amount=amount, occurred=occurred,
            note=row.get("备注", "").strip() or None, source=source, source_id=source_id,
            operators=operators, created_at=created_at, reason=row.get("冲销原因", "").strip(),
        ))
    return prepared


def _lock_cashflow_sequences(session: Session, prepared: list[PreparedCashflow]) -> None:
    """按资金账户 → 编号锁序推进序列，并复查现有流水。"""
    # 保持订单 → 资金账户 → 编号的锁序，避免与普通资金操作互相等待。
    # 已入账的历史流水仅核对，停用账户不可新增。新增落账仍由资金服务复核账户状态。
    known = set(session.scalars(select(Cashflow.flow_no).where(
        Cashflow.flow_no.in_([item.number for item in prepared]), Cashflow.deleted_at.is_(None),
    )))
    for pool_id in sorted({item.pool.id for item in prepared if item.number not in known}):
        assert_pool_usable(session, pool_id)
    existing_numbers = set(session.scalars(select(Cashflow.flow_no).where(
        Cashflow.flow_no.in_([item.number for item in prepared])
    ).with_for_update()))
    grouped: dict[str, list[int]] = {}
    for item in prepared:
        if item.source == "MANUAL" and item.number not in existing_numbers:
            key = SequenceKey.CASHFLOW_IN.value if item.direction == "IN" else SequenceKey.CASHFLOW_OUT.value
            grouped.setdefault(key, []).append(int(item.number[2:]))
    for key in sorted(grouped):
        sequence = session.scalar(select(DocumentSequence).where(DocumentSequence.sequence_key == key).with_for_update().execution_options(populate_existing=True))
        if sequence is None:
            raise Validation("资金流水编号序列未初始化")
        sequence.current_value = max(sequence.current_value, max(grouped[key]))
    session.flush()


def _load_cashflow_event_context(
    session: Session, prepared: list[PreparedCashflow], deferred_events: set[str],
    order_ids: list[int],
) -> tuple[dict[str, OrderEvent], dict[int, str], dict[tuple[int, str], list[Cashflow]]]:
    """校验延迟资金的事件合计，并预载来源事件与已有流水。"""
    sources = {item.source_id for item in prepared if item.source == "ORDER_EVENT"}
    events = {event.event_no: event for event in session.scalars(select(OrderEvent).where(
        OrderEvent.event_no.in_(sources), OrderEvent.is_posted.is_(True),
    ))} if sources else {}
    totals = defaultdict(Decimal)
    for item in prepared:
        if item.source == "ORDER_EVENT" and item.source_id in deferred_events:
            totals[item.source_id] += item.amount
    for number, total in totals.items():
        event = events.get(number)
        if event is None:
            raise Validation("找不到资金明细对应的操作")
        if event.event_type == "CANCEL" and total != event.amount:
            raise Validation("退款资金明细合计与退款事件金额不一致", details={"event_no": number})
    offset_ids = {event.offset_event_id for number, event in events.items()
                  if number in deferred_events and event.event_type == "CANCEL" and event.offset_event_id}
    offset_types = {oid: kind for oid, kind in session.execute(
        select(OrderEvent.id, OrderEvent.event_type).where(OrderEvent.id.in_(offset_ids))
    )} if offset_ids else {}
    by_source: dict[tuple[int, str], list[Cashflow]] = {}
    matched_sources = sources.difference(deferred_events)
    if matched_sources:
        for flow in session.scalars(select(Cashflow).where(
            Cashflow.order_id.in_(order_ids),
            Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id.in_(matched_sources),
        ).order_by(Cashflow.id).with_for_update().execution_options(populate_existing=True)):
            by_source.setdefault((flow.order_id, flow.source_id), []).append(flow)
    return events, offset_types, by_source


def _apply_order_event_cashflow(
    session: Session, item: PreparedCashflow, user: CurrentUser,
    existing: Cashflow | None, events: dict[str, OrderEvent], offset_types: dict[int, str],
    by_source: dict[tuple[int, str], list[Cashflow]], deferred_events: set[str],
    claimed: set[int], renumbered: list[dict[str, str]],
) -> tuple[int, int]:
    """处理来源订单事件的资金明细，返回 (created, matched) 增量。"""
    details, order, pool = item.details, item.order, item.pool
    number, direction, category, attribute, amount, occurred = (
        item.number, item.direction, item.category, item.attribute, item.amount, item.occurred,
    )
    event = events.get(item.source_id)
    if event is None or event.order_id != order.id:
        raise Validation("关联业务事件不存在，请先导入来源事件", details=details)
    if item.source_id in deferred_events:
        expected_direction = {"BUY": "OUT", "SELL": "IN"}.get(event.event_type)
        if event.event_type == "CANCEL":
            offset_type = offset_types.get(event.offset_event_id)
            if offset_type is None:
                raise Validation("退款事件缺少关联交易", details=details)
            expected_direction = cancellation_direction_for_offset_type(offset_type)
            if occurred != event.occurred_on or pool.id != event.pool_id:
                raise Validation("退款资金明细须与退款事件日期和资金账户一致", details=details)
        expected_attribute = accounting_attribute_for_order_event(order.order_type, event.event_type)
        if category != event.event_type or direction != expected_direction or attribute != expected_attribute:
            raise Validation("资金明细类别、方向或核算属性与来源事件不一致", details=details)
        if amount <= 0:
            raise Validation("拆分资金明细金额必须大于零", details=details)
        added = create_cashflow(session, pool_id=pool.id, occurred_on=occurred, direction=direction,
                                category=category, accounting_attribute=attribute, amount=amount, order_id=order.id,
                                source_type=item.source, source_id=item.source_id, note=item.note, actor=user.username,
                                user=user, form_extra_scope=None, operator_user_ids=item.operators)
        if added.flow_no != number:
            renumbered.append({"source": number, "current": added.flow_no})
        claimed.add(added.id)
        return 1, 0
    if existing is not None and (existing.order_id != order.id or existing.source_type != item.source or existing.source_id != item.source_id):
        raise Validation("流水号与已有记录冲突", details=details)
    candidates = by_source.get((order.id, item.source_id), ())
    candidates = [flow for flow in candidates if flow.id not in claimed and user.can_see_pool(flow.pool_id)
                  and flow.pool_id == pool.id and flow.direction == direction and flow.category == category
                  and flow.accounting_attribute == attribute and flow.amount == amount and flow.occurred_on == occurred
                  and (item.note is None or flow.note == item.note)
                  and (item.operators is None or flow.operator_user_ids == item.operators)]
    exact = next((flow for flow in candidates if flow.flow_no == number), None)
    chosen = exact or (candidates[0] if len(candidates) == 1 else None)
    if chosen is None:
        raise Validation("来源事件与资金明细无法唯一对应，请核对后再导入", details=details)
    rebate_time = (event.posted_at or event.created_at).replace(year=occurred.year, month=occurred.month, day=occurred.day)
    if item.created_at is not None and category == "REBATE" and rebate_time != item.created_at:
        raise Validation("返点流水时间与返点记录不一致", details=details)
    claimed.add(chosen.id)
    if chosen.flow_no != number:
        renumbered.append({"source": number, "current": chosen.flow_no})
    return 0, 1


def _apply_non_event_cashflow(
    session: Session, item: PreparedCashflow, user: CurrentUser,
    existing: Cashflow | None, entry_sources: dict[str, str | None],
) -> tuple[int, int]:
    """核对建单费用或处理手工资金明细，返回 (created, matched) 增量。"""
    details, order, pool = item.details, item.order, item.pool
    if item.source == "ORDER" and (existing is None or item.source_id != order.order_no
                                   or existing.source_id != item.source_id or item.direction != "OUT"):
        raise Validation("建单费用须匹配本订单原始支出，不能新增或改挂", details=details)
    if existing is not None:
        if (existing.deleted_at is not None or not user.can_see_pool(existing.pool_id) or existing.order_id != order.id or existing.pool_id != pool.id
                or existing.source_type != item.source or existing.direction != item.direction or existing.category != item.category
                or existing.accounting_attribute != item.attribute or existing.amount != item.amount or existing.occurred_on != item.occurred
                or (item.note is not None and existing.note != item.note)
                or (item.operators is not None and existing.operator_user_ids != item.operators)
                or (item.created_at is not None and existing.created_at.replace(year=item.occurred.year, month=item.occurred.month, day=item.occurred.day) != item.created_at)):
            raise Validation("已有流水与文件内容不一致，请通过原业务核对", details=details)
        if entry_sources[item.number] is not None and existing.entry_source != entry_sources[item.number]:
            raise Validation("已有流水登记入口与文件不一致", details=details)
        return 0, 1
    added = create_cashflow(session, pool_id=pool.id, occurred_on=item.occurred, direction=item.direction,
                    category=item.category, accounting_attribute=item.attribute, amount=item.amount, order_id=order.id,
                    source_type="MANUAL", note=item.note, actor=user.username, user=user,
                    form_extra_scope="REFUND", imported_flow_no=item.number, operator_user_ids=item.operators,
                    entry_source=entry_sources[item.number])
    if item.created_at is not None:
        added.created_at = item.created_at
        session.flush()
    return 1, 0


class CashflowBatch(NamedTuple):
    prepared: list[PreparedCashflow]
    entry_sources: dict[str, str | None]
    order_ids: list[int]


def prepare_cashflows(
    session: Session, tables: dict[str, ImportTable], records: list[dict[str, str]],
    actions: dict[str, str], user: CurrentUser,
) -> CashflowBatch:
    """在返点与交易自动发号前预留手工流水号，失败随整批回滚。"""
    if not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("当前角色无权登记订单资金明细")
    rows = detail_records(tables, records, actions, section="cashflows", label="资金明细")
    order_numbers = sorted({item[2].get("订单号", "").strip().upper() for item in rows})
    orders = {order.order_no: order for order in session.scalars(select(Order).where(
        Order.order_no.in_(order_numbers)
    ).order_by(Order.id).with_for_update().execution_options(populate_existing=True)).all()}
    seen: set[str] = set()
    entry_sources: dict[str, str | None] = {}
    pools_by_code: dict[str, Pool | None] = {}
    operators_by_name: dict[str, list[int] | None] = {}
    prepared = _prepare_cashflow_rows(
        session, rows, user, orders, seen, entry_sources, pools_by_code, operators_by_name,
    )
    _lock_cashflow_sequences(session, prepared)
    return CashflowBatch(prepared, entry_sources, [order.id for order in orders.values()])


def import_cashflows(
    session: Session, tables: dict[str, ImportTable], records: list[dict[str, str]],
    actions: dict[str, str], user: CurrentUser, *, deferred_events: set[str] | None = None, batch: CashflowBatch | None = None,
) -> tuple[int, int, list[dict[str, str]]]:
    deferred_events = deferred_events or set()
    prepared, entry_sources, order_ids = batch or prepare_cashflows(session, tables, records, actions, user)
    # 等待序列锁及生成来源凭证后，按实际流水号重新核对。
    existing_by_no = {flow.flow_no: flow for flow in session.scalars(select(Cashflow).where(
        Cashflow.flow_no.in_([item.number for item in prepared])
    ).with_for_update().execution_options(populate_existing=True))}
    events, offset_types, by_source = _load_cashflow_event_context(
        session, prepared, deferred_events, order_ids,
    )
    created = matched = 0
    renumbered: list[dict[str, str]] = []
    claimed: set[int] = set()
    for item in prepared:
        existing = existing_by_no.get(item.number)
        if item.source == "ORDER_EVENT":
            created_delta, matched_delta = _apply_order_event_cashflow(
                session, item, user, existing, events, offset_types, by_source,
                deferred_events, claimed, renumbered,
            )
        else:
            created_delta, matched_delta = _apply_non_event_cashflow(
                session, item, user, existing, entry_sources,
            )
        created += created_delta
        matched += matched_delta
    return created, matched, renumbered
