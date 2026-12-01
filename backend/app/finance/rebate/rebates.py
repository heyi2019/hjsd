"""finance 返点服务（REB-01）。"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session

from app.core.input_validation import positive_amount
from app.shared.audit import record_audit
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import (
    AuditAction,
    CashflowSourceType,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.shared.operation_operators import validate_optional_operator_ids
from app.shared.form_field_rules import validate_form_extra
from app.shared.rebate_links import REBATE_CORRECTION_REASON
from app.finance.rebate.rebate_lock import LockedRebate, lock_rebate_links


def _restore_rebate_links(locked: LockedRebate) -> bool:
    """恢复已核验的返点、事件及流水关联，返回是否修复了缺失关联。"""
    record, event, flow = locked
    repaired = event.source_type != CashflowSourceType.REBATE.value or not event.source_id or not flow.source_id
    event.source_type = CashflowSourceType.REBATE.value
    event.source_id = record.rebate_no
    flow.source_id = event.event_no
    return repaired


def update_rebate(
    session: Session,
    rebate_id: int,
    *,
    actor: str,
    amount: Any = None,
    collected_on: date | None = None,
    collected_at: datetime | None = None,
    note: str | None = None,
    operator_user_ids: list[int] | None = None,
    form_extra: dict[str, Any] | None = None,
    user: CurrentUser | None = None,
) -> RebateRecord:
    locked = lock_rebate_links(session, rebate_id, user=user)
    return update_locked_rebate(session, locked, actor=actor, amount=amount, collected_on=collected_on,
                                collected_at=collected_at, note=note, operator_user_ids=operator_user_ids, form_extra=form_extra)


def update_locked_rebate(
    session: Session, locked: LockedRebate, *, actor: str, amount: Any = None,
    collected_on: date | None = None, collected_at: datetime | None = None,
    note: str | None = None, operator_user_ids: list[int] | None = None,
    form_extra: dict[str, Any] | None = None,
) -> RebateRecord:
    """更新已锁定并核验的返点、事件和流水。"""
    record, action_event, flow = locked
    if collected_at is not None:
        if collected_at.tzinfo is not None:
            raise Validation("返点时间不能包含时区")
        if collected_on is not None and collected_on != collected_at.date():
            raise Validation("返点日期与返点时间不一致")
        collected_on = collected_at.date()
    new_amount = positive_amount(amount, field="amount") if amount is not None else record.amount
    previous_at = (action_event.posted_at or action_event.created_at).replace(
        year=record.collected_on.year, month=record.collected_on.month, day=record.collected_on.day)
    before = {"amount": str(record.amount), "collected_on": str(record.collected_on), "note": record.note,
              "collected_at": previous_at.isoformat(),
              "operator_user_ids": record.operator_user_ids, "form_extra": record.form_extra,
              "event_source_type": action_event.source_type, "event_source_id": action_event.source_id,
              "flow_source_id": flow.source_id}
    if amount is not None:
        record.amount = new_amount
    if collected_on is not None:
        record.collected_on = collected_on
    if note is not None:
        record.note = note
    if operator_user_ids is not None:
        record.operator_user_ids = validate_optional_operator_ids(session, operator_user_ids)
    old_extra = dict(record.form_extra or {})
    if form_extra is not None:
        record.form_extra = validate_form_extra(session, order_type_code="INVREBATE", values=form_extra) or None
    repaired_link = _restore_rebate_links(locked)
    action_event.amount = record.amount
    action_event.occurred_on = record.collected_on
    if collected_at is not None:
        action_event.posted_at = collected_at.replace(microsecond=0)
        flow.created_at = collected_at.replace(microsecond=0)
    action_event.note = record.note
    action_event.updated_by = actor
    flow.amount = record.amount
    flow.occurred_on = record.collected_on
    flow.note = record.note or f"{record.rebate_type} 返点"
    flow.updated_by = actor
    if operator_user_ids is not None:
        action_event.operator_user_ids = record.operator_user_ids
        flow.operator_user_ids = record.operator_user_ids
    if form_extra is not None:
        event_extra = dict(action_event.form_extra or {})
        for key in old_extra:
            event_extra.pop(key, None)
        event_extra.update(record.form_extra or {})
        event_extra["rebate_type"] = record.rebate_type
        action_event.form_extra = event_extra
        flow.form_extra = record.form_extra
    record.updated_by = actor
    session.flush()
    current_at = (action_event.posted_at or action_event.created_at).replace(
        year=record.collected_on.year, month=record.collected_on.month, day=record.collected_on.day)
    record_audit(session, action=AuditAction.REBATE_UPDATE, entity_type="rebate_record", entity_id=record.rebate_no, actor=actor, before=before, after={"amount": str(record.amount), "collected_on": str(record.collected_on), "collected_at": current_at.isoformat(), "note": record.note, "operator_user_ids": record.operator_user_ids, "form_extra": record.form_extra, "event_no": action_event.event_no, "flow_no": flow.flow_no, "repaired_link": repaired_link})
    return record


def delete_rebate(session: Session, rebate_id: int, *, actor: str, user: CurrentUser | None = None,
                  reversed_on: date | None = None, operator_user_ids: list[int] | None = None) -> Cashflow:
    """撤销误登记，保留原凭证并冲销唯一关联的收入流水。"""
    locked = lock_rebate_links(session, rebate_id, user=user)
    return delete_locked_rebate(session, locked, actor=actor, user=user, reversed_on=reversed_on, operator_user_ids=operator_user_ids)


def delete_locked_rebate(session: Session, locked: LockedRebate, *, actor: str, user: CurrentUser | None = None,
                         reversed_on: date | None = None, operator_user_ids: list[int] | None = None) -> Cashflow:
    """撤销已锁定并核验的返点流水。"""
    from app.finance.cashflow.writes.reverse import reverse_cashflow

    record, event, flow = locked
    # 经创建审计验证的历史缺失关联，在同一事务内修复后再撤销。
    _restore_rebate_links(locked)
    session.flush()
    reversal = reverse_cashflow(session, flow.id, reversed_on=reversed_on or now_second().date(), actor=actor,
                                reason=REBATE_CORRECTION_REASON, user=user,
                                allow_rebate_correction=True, operator_user_ids=operator_user_ids)
    record_audit(session, action=AuditAction.REBATE_DELETE, entity_type="rebate_record", entity_id=record.rebate_no,
                 actor=actor, before={"amount": str(record.amount), "event_no": event.event_no, "flow_no": flow.flow_no},
                 after={"reversal_flow_no": reversal.flow_no}, reason=REBATE_CORRECTION_REASON)
    return reversal


__all__ = [
    "update_rebate",
    "delete_rebate",
]

