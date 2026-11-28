"""通过返点创建审计验证事件、流水的唯一对应关系。"""
from __future__ import annotations

from collections import defaultdict
from typing import NamedTuple
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.foundation import AuditLog
from app.domain.trade import Cashflow, OrderEvent


class RebateAuditEvidence(NamedTuple):
    verified: dict[str, tuple[OrderEvent, Cashflow]]
    with_existing_flow: set[str]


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
    flows = {item.flow_no: item for item in session.scalars(select(Cashflow).where(Cashflow.flow_no.in_(flow_nos)))} if flow_nos else {}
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
                or event.order_id != candidates[number] or event.event_type != "REBATE" or not event.is_posted
                or event.source_type not in (None, "", "REBATE") or event.source_id not in (None, "", number)
                or flow.order_id != candidates[number] or flow.direction != "IN" or flow.category != "REBATE"
                or flow.source_type != "ORDER_EVENT" or flow.source_id not in (None, "", event_no)):
            continue
        result[number] = (event, flow)
    return RebateAuditEvidence(result, with_existing_flow)
