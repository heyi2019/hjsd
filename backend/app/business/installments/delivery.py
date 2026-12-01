"""分期结清后的账号交付。"""
from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy.orm import Session

from app.business.orders.event_processing.events import post_event
from app.core.errors import ErrorCode, Validation
from app.core.security import CurrentUser
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.enums import AuditAction, EventType, InstallmentStatus
from app.domain.trade_models.installment import Installment
from app.shared.audit import record_audit
from app.shared.operation_operators import upsert_operation_operators
from ._shared import _merge_form_extra, get_installment


def deliver(
    session: Session,
    installment_id: int,
    *,
    delivered_on: date,
    note: str,
    bound_phone: str | None = None,
    bound_phone_owner: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    actor: str,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
) -> Installment:
    """换绑交付：只能从 `SETTLED` 进入，生成无金额 `DELIVER`（A04 / A05）。"""
    installment = get_installment(session, installment_id, user, for_update=True)
    _merge_form_extra(
        session, installment, scope="INSTDELIVER", values=form_extra,
        context={"delivered_on": delivered_on, "note": note, "bound_phone": bound_phone,
                 "bound_phone_owner": bound_phone_owner, "operator_user_ids": operator_user_ids},
    )
    if installment.status != InstallmentStatus.SETTLED.value:
        raise Validation(
            f"合约 {installment.inst_no} 未结清（{installment.status}），不可换绑交付",
            code=ErrorCode.DELIVERY_CONDITION_UNMET,
            details={"inst_no": installment.inst_no, "status": installment.status},
        )
    if not note:
        raise Validation(
            "交付必须记录换绑凭证", code=ErrorCode.DELIVERY_CONDITION_UNMET,
            details={"field": "note"},
        )

    post_event(
        session,
        installment.order_id,
        event_type=EventType.DELIVER.value,
        occurred_on=delivered_on,
        actor=actor,
        note=note,
        bound_phone=bound_phone,
        bound_phone_owner=bound_phone_owner,
        form_extra=form_extra,
        operator_user_ids=operator_user_ids,
        user=user,
        allow_installment_delivery=True,
    )
    installment.status = transition(
        INSTALLMENT_TRANSITIONS, installment.status, "DELIVER", entity="分期合约"
    )
    installment.delivered_on = delivered_on
    installment.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.DELIVER_CREATE,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={"delivered_on": delivered_on.isoformat()},
    )
    upsert_operation_operators(
        session,
        entity_type="installment",
        entity_id=installment.inst_no,
        operation_key="DELIVER",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return installment
