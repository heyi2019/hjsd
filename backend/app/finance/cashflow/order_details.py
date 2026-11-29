"""订单资金收支弹窗：手工收支及可核对的返点收入。"""
from __future__ import annotations

from collections import defaultdict
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import AuditAction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.users import User
from app.finance._common import _positive
from app.finance.cashflow.writes._shared import _get_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow
from app.finance.rebate_access import LockedRebate, lock_rebate_links
from app.finance.rebates import delete_locked_rebate, update_locked_rebate
from app.shared.audit import record_audit
from app.shared.operation_operators import validate_optional_operator_ids
from app.shared.order_access import get_order
from app.shared.order_amounts import business_cashflow_filter
from app.shared.rebate_links import rebate_audit_evidence, rebate_timestamps


def _rows(session: Session, order_id: int, user: CurrentUser) -> list[tuple[Cashflow, RebateRecord | None]]:
    get_order(session, order_id, user)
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
    for flow in flows:
        if flow.source_type == "ORDER_EVENT" and flow.source_id:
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
                or flow.direction != "IN" or flow.category != "REBATE" or not event.is_posted):
            continue
        result.append((flow, record))
    result.sort(key=lambda pair: pair[0].id)
    return result


def _output(session: Session, rows: list[tuple[Cashflow, RebateRecord | None]]) -> list[dict]:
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
    editable = _rows(session, order_id, user)
    if scope == "manual":
        return _output(session, [(flow, rebate) for flow, rebate in editable
                                 if flow.source_type == "MANUAL" and flow.entry_source == "ORDER_CASHFLOW"])
    editable_by_id = {flow.id: rebate for flow, rebate in editable}
    flows = session.scalars(select(Cashflow).where(Cashflow.order_id == order_id, business_cashflow_filter()).order_by(Cashflow.id)).all()
    rows = [(flow, editable_by_id.get(flow.id)) for flow in flows if user.can_see_pool(flow.pool_id)]
    result = _output(session, rows)
    for row in result:
        if row["id"] not in editable_by_id:
            row["kind"] = "OTHER"
    return result


def _locked(session: Session, order_id: int, flow_id: int, user: CurrentUser) -> tuple[Cashflow, LockedRebate | None]:
    candidates = {flow.id: rebate for flow, rebate in _rows(session, order_id, user)}
    if flow_id not in candidates:
        raise NotFound("资金明细不存在")
    rebate = candidates[flow_id]
    if rebate:
        locked = lock_rebate_links(session, rebate.id, user=user)
        flow = locked.flow
        if flow.id != flow_id or flow.order_id != order_id:
            raise Conflict("资金明细关联已变化，请刷新后重试")
        return flow, locked
    flow = _get_cashflow(session, flow_id, user, for_update=True)
    if flow.order_id != order_id or flow.source_type != "MANUAL":
        raise Conflict("资金明细关联已变化，请刷新后重试")
    if session.scalar(select(Cashflow.id).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow.flow_no)):
        raise Conflict("资金明细已删除，请刷新后重试")
    return flow, None


def _assert_expected(session: Session, flow: Cashflow, rebate: RebateRecord | None, expected) -> dict:
    current = _output(session, [(flow, rebate)])[0]
    if ((expected.pool_id is not None and current["pool_id"] != expected.pool_id)
            or (expected.direction is not None and current["direction"] != expected.direction)
            or Decimal(str(current["amount"])) != expected.amount or current["created_at"] != expected.created_at
            or current["operator_user_ids"] != expected.operator_user_ids or current["note"] != expected.note):
        raise Conflict("资金明细已被修改，请刷新后重试")
    return current


def update_detail(session: Session, order_id: int, flow_id: int, payload, actor: str, user: CurrentUser) -> dict:
    flow, locked = _locked(session, order_id, flow_id, user)
    rebate = locked.record if locked else None
    before = _assert_expected(session, flow, rebate, payload.expected)
    if payload.created_at.tzinfo is not None:
        raise Validation("创建时间不能包含时区")
    if rebate and payload.note is not None:
        raise Validation("返点备注不能修改")
    amount = _positive(payload.amount, field="amount")
    time_changed = payload.created_at.replace(microsecond=0) != before["created_at"]
    operators_changed = payload.operator_user_ids != (flow.operator_user_ids or [])
    operators = validate_optional_operator_ids(session, payload.operator_user_ids) if operators_changed else None
    if locked:
        update_locked_rebate(session, locked, actor=actor, amount=amount,
                             collected_at=payload.created_at if time_changed else None, operator_user_ids=operators)
    else:
        if payload.note is None or not payload.note.strip():
            raise Validation("请输入收支备注")
        flow.amount = amount
        if operators_changed:
            flow.operator_user_ids = operators
        flow.note = payload.note.strip()
        flow.updated_by = actor
    if time_changed:
        flow.created_at = payload.created_at.replace(microsecond=0)
        flow.occurred_on = payload.created_at.date()
    session.flush()
    after = _output(session, [(flow, rebate)])[0]
    def audit_values(row):
        return {"amount": str(row["amount"]), "created_at": row["created_at"].isoformat(),
                "operator_user_ids": row["operator_user_ids"], "note": row["note"]}
    record_audit(session, action=AuditAction.CASHFLOW_UPDATE, entity_type="cashflow", entity_id=flow.flow_no,
                 actor=actor, before=audit_values(before), after=audit_values(after))
    return after


def remove_detail(session: Session, order_id: int, flow_id: int, expected, actor: str, user: CurrentUser) -> None:
    flow, locked = _locked(session, order_id, flow_id, user)
    _assert_expected(session, flow, locked.record if locked else None, expected)
    if locked:
        delete_locked_rebate(session, locked, actor=actor, user=user)
    else:
        reverse_cashflow(session, flow.id, actor=actor, user=user, reversed_on=now_second().date(),
                         reason="资金收支误登记撤销", form_extra_scope=None)
