"""订单资金明细编辑与撤销。"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.input_validation import positive_amount
from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import AuditAction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.finance.cashflow.reads.order_details import detail_outputs
from app.finance.cashflow.reads.order_editable import editable_rows
from app.finance.cashflow.writes._shared import _get_cashflow
from app.finance.cashflow.writes.reverse import reverse_cashflow
from app.finance.rebate_access import LockedRebate, lock_rebate_links
from app.finance.rebates import delete_locked_rebate, update_locked_rebate
from app.shared.audit import record_audit
from app.shared.operation_operators import validate_optional_operator_ids


def _locked(session: Session, order_id: int, flow_id: int, user: CurrentUser) -> tuple[Cashflow, LockedRebate | None]:
    candidates = {flow.id: rebate for flow, rebate in editable_rows(session, order_id, user)}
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
    current = detail_outputs(session, [(flow, rebate)])[0]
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
    amount = positive_amount(payload.amount, field="amount")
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
    after = detail_outputs(session, [(flow, rebate)])[0]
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
                         reason="资金收支误登记撤销")
