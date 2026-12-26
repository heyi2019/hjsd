"""分期延期。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any
from app.core.security import CurrentUser
from sqlalchemy.orm import Session
from app.core.errors import Validation
from app.core.money import to_money
from app.domain.enums import ScheduleStatus
from app.domain.trade_models.installment import InstallmentSchedule
from .adjustment import finish_adjustment, prepare_adjustment
from ..reconciliation import reconcile_installment


def extend_schedule(
    session: Session,
    installment_id: int,
    *,
    period_no: int,
    new_due_on: date,
    actor: str,
    reason: str | None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> InstallmentSchedule:
    """修改未收期次到期日，并通过审计保留原计划日期。"""
    installment, locked_rows, schedule, text_reason, checked = prepare_adjustment(
        session, installment_id, user, actor=actor, expected_revision=expected_revision, period_no=period_no,
        reason=reason, operator_user_ids=operator_user_ids, form_extra=form_extra,
        action="延期", fields={"new_due_on": new_due_on},
    )
    if to_money(schedule.received_amount) + to_money(schedule.waived_amount) >= to_money(schedule.due_amount):
        raise Validation("该期没有剩余应收，不可延期", details={"period_no": period_no})
    if new_due_on <= schedule.due_on:
        raise Validation("延期后的到期日必须晚于原到期日", details={"field": "new_due_on"})
    reconcile_installment(session, installment, locked_rows=locked_rows)
    original_due_on = schedule.due_on
    schedule.due_on = new_due_on
    if schedule.period_no == 1:
        installment.first_due_on = new_due_on
    if schedule.status == ScheduleStatus.OVERDUE.value and new_due_on >= date.today():
        schedule.status = ScheduleStatus.PENDING.value
    return finish_adjustment(
        session, installment, locked_rows, schedule, actor=actor, reason=text_reason,
        operator_user_ids=operator_user_ids, checked=checked,
        before={"due_on": original_due_on.isoformat()}, after={"due_on": new_due_on.isoformat()},
    )
