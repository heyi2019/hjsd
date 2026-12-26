"""登记分期违约。"""
from __future__ import annotations
from collections.abc import Mapping
from typing import Any
from app.shared.audit import record_audit
from app.core.security import CurrentUser
from sqlalchemy.orm import Session
from app.core.errors import ErrorCode, Validation
from app.shared.operation_operators import upsert_operation_operators
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.enums import AuditAction, InstallmentStatus
from app.domain.trade_models.installment import Installment
from ..reconciliation import reconcile_installment
from ..write_lock import lock_installment_for_write
from app.business.installments.form_fields import merge_form_extra, configured_reason
from app.business.installments.schedule_rules import prepare_overdue_action


def mark_default(
    session: Session,
    installment_id: int,
    *,
    actor: str,
    reason: str | None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> Installment:
    """将逾期合约置为违约，保留未收计划供后续追偿。"""
    installment, locked_rows = lock_installment_for_write(
        session, installment_id, user, expected_revision=expected_revision,
        reopen_actor=actor, require_plan=True,
    )
    context = {"reason": reason, "operator_user_ids": operator_user_ids}
    text_reason = configured_reason(session, "INSTDEFAULT", reason, {**(form_extra or {}), **context}, "违约处置必须填写原因")
    checked = merge_form_extra(
        session, installment, scope="INSTDEFAULT", values=form_extra,
        context=context,
    )
    assert locked_rows is not None
    prepare_overdue_action(installment, locked_rows)
    if installment.status != InstallmentStatus.OVERDUE.value:
        raise Validation(
            f"合约 {installment.inst_no} 当前不是逾期状态，不能登记违约",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"inst_no": installment.inst_no, "status": installment.status},
        )
    reconcile_installment(session, installment, locked_rows=locked_rows)
    installment.status = transition(
        INSTALLMENT_TRANSITIONS,
        installment.status,
        "DEFAULT",
        entity="分期合约",
    )
    installment.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.INSTALLMENT_DEFAULT,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={"status": installment.status, **({"form_extra": checked} if checked else {})},
        reason=text_reason,
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="DEFAULT",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return installment
