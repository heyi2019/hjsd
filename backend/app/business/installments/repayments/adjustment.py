"""延期与减免共用的合约、表单及目标期次校验。"""
from collections.abc import Mapping
from datetime import date
from typing import Any, Literal

from sqlalchemy.orm import Session

from app.business.shared.installments.dates import validate_sale_date
from app.business.shared.order_detail.timestamps import business_timestamp
from app.domain.enums import AuditAction
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import load_form_definitions
from app.shared.operation_operators import upsert_operation_operators
from app.shared.orders.installment_amounts import display_period
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.trade_models.installment import Installment, InstallmentSchedule

from app.business.installments.schedule_rules import SCHEDULE_CLOSED_STATUSES, adjustable_schedule, overdue_periods, restore_when_overdue_cleared
from app.business.installments.form_fields import merge_form_extra, configured_reason
from ..write_lock import lock_installment_for_write


def prepare_adjustment(
    session: Session, installment_id: int, user: CurrentUser | None, *, actor: str,
    expected_revision: str | None, period_no: int, reason: str | None, operator_user_ids: list[int] | None,
    form_extra: Mapping[str, Any] | None, action: Literal["延期", "减免"], fields: dict[str, Any],
) -> tuple[Installment, list[InstallmentSchedule], InstallmentSchedule, str | None, dict[str, Any]]:
    item, rows = lock_installment_for_write(
        session, installment_id, user, expected_revision=expected_revision, reopen_actor=actor, require_plan=True,
    )
    assert rows is not None
    scope = "INSTWAIVE" if action == "减免" else "INSTEXTEND"
    context = {
        **fields, "reason": reason, "period_no": display_period(period_no, item.down_payment),
        "operator_user_ids": operator_user_ids,
    }
    definitions = load_form_definitions(session, scope)
    text = configured_reason(session, scope, reason, {**(form_extra or {}), **context},
                             f"{action}必须填写原因", form_definitions=definitions)
    if item.status in SCHEDULE_CLOSED_STATUSES:
        raise Validation(f"已结束的分期合约不能{action}")
    if action == "减免":
        waived_on: date = fields["waived_on"]
        if waived_on > now_second().date():
            raise Validation("减免日期不能晚于今天", details={"field": "waived_on"})
        validate_sale_date(session, item, waived_on, "waived_on", "减免日期")
    checked = merge_form_extra(session, item, scope=scope, values=form_extra, context=context,
                                form_definitions=definitions)
    return item, rows, adjustable_schedule(rows, period_no, action), text, checked


def finish_adjustment(
    session: Session, installment: Installment, rows: list[InstallmentSchedule], schedule: InstallmentSchedule,
    *, actor: str, reason: str | None, operator_user_ids: list[int] | None, checked: dict[str, Any],
    before: dict[str, Any], after: dict[str, Any], waived_on: date | None = None,
) -> InstallmentSchedule:
    """期次变化与审计同事务保存。减免按业务日记时，延期保留实际操作时间。"""
    installment.updated_by = actor
    restore_when_overdue_cleared(installment, overdue_periods(rows))
    session.flush()
    action = "WAIVE" if waived_on is not None else "EXTEND"
    period = schedule.period_no
    audit = record_audit(
        session, action=AuditAction.INSTALLMENT_WAIVE if waived_on is not None else AuditAction.INSTALLMENT_EXTEND,
        entity_type="installment", entity_id=installment.inst_no, actor=actor,
        before={"period_no": period, **before},
        after={"period_no": period, **after, **({"form_extra": checked} if checked else {})},
        reason=reason,
    )
    upsert_operation_operators(
        session, entity_type="installment", entity_id=installment.inst_no,
        operation_key=f"{action}:{period}:{audit.id}", actor=actor, operator_user_ids=operator_user_ids,
        occurred_at=business_timestamp(waived_on, audit.occurred_at) if waived_on is not None else None,
    )
    return schedule
