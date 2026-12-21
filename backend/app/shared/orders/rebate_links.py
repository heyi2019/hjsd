"""通过返点创建审计验证事件、流水的唯一对应关系。"""
from __future__ import annotations

from collections import defaultdict
from datetime import datetime
from typing import NamedTuple
from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord

REBATE_CORRECTION_REASON = "返点误登记撤销"


def rebate_pool_filter(pool_ids: frozenset[int]):
    return rebate_flow_exists(pool_ids) if pool_ids else False


def rebate_flow_exists(pool_ids: frozenset[int] | None = None):
    """返点事件不直接记录账户，按同一订单的实际入账流水判定。"""
    event = aliased(OrderEvent)
    flow = aliased(Cashflow)
    return select(flow.id).select_from(event).join(flow, (
        (flow.source_type == "ORDER_EVENT") & (flow.source_id == event.event_no)
        & (flow.order_id == event.order_id)
    )).where(
        event.order_id == RebateRecord.source_order_id, event.event_type == "REBATE",
        event.source_type == "REBATE", event.source_id == RebateRecord.rebate_no,
        event.is_posted.is_(True), flow.direction == "IN", flow.category == "REBATE",
        flow.pool_id.in_(pool_ids) if pool_ids is not None else True, flow.deleted_at.is_(None),
    ).correlate(RebateRecord).exists()


def active_rebate_filter():
    """有效返点：误登记撤销由对应原收入的冲销流水标识。"""
    event = aliased(OrderEvent)
    original = aliased(Cashflow)
    reversal = aliased(Cashflow)
    return ~select(reversal.id).select_from(event).join(original, (
        (original.source_type == "ORDER_EVENT") & (original.source_id == event.event_no)
    )).join(reversal, (
        (reversal.source_type == "REVERSAL") & (reversal.source_id == original.flow_no)
    )).where(
        reversal.reversal_reason == REBATE_CORRECTION_REASON,
        event.order_id == RebateRecord.source_order_id,
        event.event_type == "REBATE", event.source_type == "REBATE",
        event.source_id == RebateRecord.rebate_no,
    ).correlate(RebateRecord).exists()


def rebate_timestamps(session: Session, records: list[RebateRecord]) -> dict[str, datetime]:
    """批量读取业务时间；历史无关联事件时保留原有日期与创建时间口径。"""
    if not records:
        return {}
    numbers = {record.rebate_no for record in records}
    events: dict[str, list[OrderEvent]] = defaultdict(list)
    for event in session.scalars(select(OrderEvent).where(
        OrderEvent.source_type == "REBATE", OrderEvent.source_id.in_(numbers),
        OrderEvent.event_type == "REBATE", OrderEvent.is_posted.is_(True),
    )):
        events[event.source_id].append(event)
    # 历史记录的来源回指可能缺失，但创建审计能唯一确认事件与流水。
    missing = {record.rebate_no: record.source_order_id for record in records
               if not any(event.order_id == record.source_order_id for event in events[record.rebate_no])}
    audited = rebate_audit_evidence(session, missing).verified
    result = {}
    for record in records:
        linked = [event for event in events[record.rebate_no] if event.order_id == record.source_order_id]
        event = linked[0] if len(linked) == 1 else audited.get(record.rebate_no, (None, None))[0]
        timestamp = (event.posted_at or event.created_at) if event is not None else record.created_at
        result[record.rebate_no] = timestamp.replace(year=record.collected_on.year, month=record.collected_on.month, day=record.collected_on.day)
    return result


class RebateAuditEvidence(NamedTuple):
    verified: dict[str, tuple[OrderEvent, Cashflow]]
    with_existing_flow: set[str]


def rebate_links_match(event: OrderEvent, flow: Cashflow, *, order_id: int, rebate_no: str) -> bool:
    """核对返点事件及收入流水是否属于同一订单和凭证链。"""
    return (
        event.order_id == order_id and event.event_type == "REBATE" and event.is_posted
        and event.source_type in (None, "", "REBATE") and event.source_id in (None, "", rebate_no)
        and flow.deleted_at is None and flow.order_id == order_id and flow.direction == "IN" and flow.category == "REBATE"
        and flow.source_type == "ORDER_EVENT" and flow.source_id in (None, "", event.event_no)
    )


def rebate_audit_evidence(session: Session, candidates: dict[str, int]) -> RebateAuditEvidence:
    """一次读取创建审计，分别返回可验证关联和已存在的审计流水。"""
    if not candidates:
        return RebateAuditEvidence({}, set())
    proofs: dict[str, set[tuple[str, str]]] = defaultdict(set)
    pointers: dict[str, set[str]] = defaultdict(set)
    audits = session.execute(select(AuditLog.entity_id, AuditLog.after_json).where(
        AuditLog.entity_type == "rebate_record", AuditLog.action == "REBATE_CREATE", AuditLog.entity_id.in_(candidates),
    )).all()
    for number, after in audits:
        if not isinstance(after, dict) or not isinstance(after.get("flow_no"), str):
            continue
        flow_no = after["flow_no"]
        pointers[number].add(flow_no)
        if isinstance(after.get("event_no"), str):
            proofs[number].add((after["event_no"], flow_no))
    pairs = {number: next(iter(values)) for number, values in proofs.items() if len(values) == 1}
    event_nos = {pair[0] for pair in pairs.values()}
    flow_nos = {flow_no for values in pointers.values() for flow_no in values}
    events = {item.event_no: item for item in session.scalars(select(OrderEvent).where(OrderEvent.event_no.in_(event_nos)))} if event_nos else {}
    flows = {item.flow_no: item for item in session.scalars(select(Cashflow).where(Cashflow.flow_no.in_(flow_nos), Cashflow.deleted_at.is_(None)))} if flow_nos else {}
    with_existing_flow = {number for number, values in pointers.items() if not values.isdisjoint(flows)}
    event_counts: dict[str, int] = defaultdict(int)
    flow_counts: dict[str, int] = defaultdict(int)
    for event_no, flow_no in pairs.values():
        event_counts[event_no] += 1
        flow_counts[flow_no] += 1
    result = {}
    for number, (event_no, flow_no) in pairs.items():
        event, flow = events.get(event_no), flows.get(flow_no)
        if (event_counts[event_no] != 1 or flow_counts[flow_no] != 1 or event is None or flow is None
                or not rebate_links_match(event, flow, order_id=candidates[number], rebate_no=number)):
            continue
        result[number] = (event, flow)
    return RebateAuditEvidence(result, with_existing_flow)
