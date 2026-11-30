"""订单资金明细读取、返点关联与响应数据组装。"""
from __future__ import annotations

from collections import defaultdict
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.order import OrderEvent
from app.domain.users import User
from app.shared.order_access import get_order
from app.shared.order_amounts import business_cashflow_filter
from app.shared.rebate_links import rebate_audit_evidence, rebate_links_match, rebate_timestamps


def editable_rows(session: Session, order_id: int, user: CurrentUser) -> list[tuple[Cashflow, RebateRecord | None]]:
    get_order(session, order_id, user)
    return _editable_rows_for_order(session, order_id, user)


def _editable_rows_for_order(session: Session, order_id: int, user: CurrentUser, *,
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


def detail_outputs(session: Session, rows: list[tuple[Cashflow, RebateRecord | None]]) -> list[dict]:
    rebate_times = rebate_timestamps(session, [rebate for _, rebate in rows if rebate is not None])
    ids = {operator for flow, _ in rows for operator in flow.operator_user_ids or []}
    names = {user.id: user.display_name or user.username for user in session.scalars(select(User).where(User.id.in_(ids)))} if ids else {}
    return [{
        "id": flow.id, "pool_id": flow.pool_id, "flow_no": flow.flow_no, "kind": "REBATE" if rebate else "MANUAL" if flow.source_type == "MANUAL" else "OTHER",
        "category": "REVERSAL" if flow.source_type == "REVERSAL" else flow.category,
        "rebate_id": rebate.id if rebate else None,
        "note": ("买号返点" if rebate.rebate_type == "BUY" else "卖号返点") if rebate else (flow.note or ""),
        "direction": flow.direction, "amount": flow.amount,
        "created_at": rebate_times[rebate.rebate_no] if rebate else flow.created_at.replace(year=flow.occurred_on.year, month=flow.occurred_on.month, day=flow.occurred_on.day),
        "operator_user_ids": flow.operator_user_ids or [],
        "operator": "、".join(names.get(id, f"用户 {id}") for id in flow.operator_user_ids or []) or flow.created_by,
    } for flow, rebate in rows]


def list_details(session: Session, order_id: int, user: CurrentUser, *, scope: Literal["all", "manual"]) -> list[dict]:
    if scope == "manual":
        get_order(session, order_id, user)
        reversal = aliased(Cashflow)
        reversed_flow = select(reversal.id).where(
            reversal.source_type == "REVERSAL", reversal.source_id == Cashflow.flow_no,
        ).correlate(Cashflow).exists()
        flows = session.scalars(select(Cashflow).where(
            Cashflow.order_id == order_id, Cashflow.source_type == "MANUAL",
            Cashflow.entry_source == "ORDER_CASHFLOW", ~reversed_flow,
        ).order_by(Cashflow.id))
        return detail_outputs(session, [(flow, None) for flow in flows if user.can_see_pool(flow.pool_id)])
    get_order(session, order_id, user)
    flow_rows = session.execute(select(Cashflow, business_cashflow_filter().label("business_visible"))
                                .where(Cashflow.order_id == order_id).order_by(Cashflow.id)).all()
    editable = _editable_rows_for_order(session, order_id, user, flows=[flow for flow, _ in flow_rows])
    editable_by_id = {flow.id: rebate for flow, rebate in editable}
    rows = [(flow, editable_by_id.get(flow.id)) for flow, visible in flow_rows if visible and user.can_see_pool(flow.pool_id)]
    result = detail_outputs(session, rows)
    for row in result:
        if row["id"] not in editable_by_id:
            row["kind"] = "OTHER"
    return result


