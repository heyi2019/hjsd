"""订单资金明细中可编辑的手工流水与返点关联。"""
from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.order import OrderEvent
from app.shared.orders.order_access import get_order
from app.shared.orders.rebate_links import rebate_audit_evidence, rebate_links_match


def editable_rows(session: Session, order_id: int, user: CurrentUser) -> list[tuple[Cashflow, RebateRecord | None]]:
    get_order(session, order_id, user)
    return editable_rows_for_order(session, order_id, user)


def editable_rows_for_order(session: Session, order_id: int, user: CurrentUser, *,
                             flows: list[Cashflow] | None = None) -> list[tuple[Cashflow, RebateRecord | None]]:
    """调用方已验证订单可见性。"""
    if flows is None:
        flows = list(session.scalars(select(Cashflow).where(Cashflow.order_id == order_id).order_by(Cashflow.id)).all())
    numbers = [flow.flow_no for flow in flows]
    reversed_numbers = set(session.scalars(select(Cashflow.source_id).where(
        Cashflow.source_type == "REVERSAL", Cashflow.source_id.in_(numbers)
    ))) if numbers else set()
    events = list(session.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "REBATE")).all())
    records = list(session.scalars(select(RebateRecord).where(RebateRecord.source_order_id == order_id)).all())
    audited = rebate_audit_evidence(session, {record.rebate_no: order_id for record in records}).verified
    direct_events: dict[str, list[OrderEvent]] = defaultdict(list)
    direct_flows: dict[str, list[Cashflow]] = defaultdict(list)
    for event in events:
        if event.source_type == "REBATE" and event.source_id:
            direct_events[event.source_id].append(event)
    event_numbers = {event.event_no for event in events} | {event.event_no for event, _ in audited.values()}
    if event_numbers:
        for flow in session.scalars(select(Cashflow).where(
            Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id.in_(event_numbers),
        )):
            direct_flows[flow.source_id].append(flow)
    result: list[tuple[Cashflow, RebateRecord | None]] = [
        (flow, None) for flow in flows if flow.source_type == "MANUAL"
        and user.can_see_pool(flow.pool_id) and flow.flow_no not in reversed_numbers
    ]
    for record in records:
        proof = audited.get(record.rebate_no)
        candidates = direct_events[record.rebate_no]
        if len(candidates) > 1 or (candidates and proof and candidates[0].id != proof[0].id):
            continue
        event = candidates[0] if candidates else proof[0] if proof else None
        if event is None:
            continue
        linked = direct_flows[event.event_no]
        if len(linked) > 1 or (linked and proof and linked[0].id != proof[1].id):
            continue
        flow = linked[0] if linked else proof[1] if proof else None
        if (flow is None or flow.flow_no in reversed_numbers or not user.can_see_pool(flow.pool_id)
                or not rebate_links_match(event, flow, order_id=order_id, rebate_no=record.rebate_no)
                or event.amount != record.amount or flow.amount != record.amount):
            continue
        result.append((flow, record))
    result.sort(key=lambda pair: pair[0].id)
    return result
