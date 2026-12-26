"""通过返点创建审计验证事件、流水的唯一对应关系。"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable, Sequence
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


def rebate_timestamps(
    session: Session, records: Sequence[RebateRecord], *, order_events: Iterable[OrderEvent] | None = None,
) -> dict[str, datetime]:
    """可复用本批订单的完整事件集。历史缺失回指时仍按原批次核验创建审计。"""
    if not records:
        return {}
    # 详情原先每 500 条核验一次。其他入口仍整批判断审计指向是否唯一。
    batch_size = 500 if order_events is not None else len(records)
    if order_events is None:
        numbers = {record.rebate_no for record in records}
        order_events = session.scalars(select(OrderEvent).where(
            OrderEvent.source_type == "REBATE", OrderEvent.source_id.in_(numbers),
            OrderEvent.event_type == "REBATE", OrderEvent.is_posted.is_(True),
        ))

    # 同一订单同一返点出现多个已过账事件时，不任选其中一个作为业务时间。
    linked: dict[tuple[int, str], OrderEvent | None] = {}
    for event in order_events:
        if event.source_type == "REBATE" and event.source_id and event.event_type == "REBATE" and event.is_posted:
            key = (event.order_id, event.source_id)
            linked[key] = event if key not in linked else None
    audited = {}
    for start in range(0, len(records), batch_size):
        missing = {r.rebate_no: r.source_order_id for r in records[start:start + batch_size]
                   if (r.source_order_id, r.rebate_no) not in linked}
        if missing:
            audited.update(rebate_audit_evidence(session, missing).verified)
    result = {}
    for record in records:
        event = linked.get((record.source_order_id, record.rebate_no))
        if event is None and record.rebate_no in audited:
            event = audited[record.rebate_no][0]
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
