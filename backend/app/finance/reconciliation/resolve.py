"""核销已登记的对账记录。"""
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import AuditAction, ReconciliationStatus
from app.domain.trade_models.cashflow import Reconciliation
from app.finance._common import _text
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import validate_form_extra
from app.shared.operation_operators import upsert_operation_operators


def _get_reconciliation(
    session: Session,
    reconciliation_id: int,
    user: CurrentUser | None = None,
) -> Reconciliation:
    item = session.get(Reconciliation, reconciliation_id, with_for_update=True, populate_existing=True)
    if item is None or (user is not None and not user.can_see_pool(item.pool_id)):
        raise NotFound(
            f"对账记录 {reconciliation_id} 不存在",
            details={"reconciliation_id": reconciliation_id},
        )
    return item


def resolve_reconciliation(
    session: Session,
    reconciliation_id: int,
    *,
    actor: str,
    reason: str,
    form_extra: dict[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
) -> Reconciliation:
    text_reason = _text(
        reason,
        field="reason",
        message="核销对账必须填写处理说明",
        type_message="核销对账必须填写处理说明",
    )
    item = _get_reconciliation(session, reconciliation_id, user)
    if item.status != ReconciliationStatus.OPEN.value:
        raise Validation("该对账记录已核销", details={"reconciliation_id": item.id})
    checked_extra = validate_form_extra(
        session, order_type_code="FUNDCLEAR", values=form_extra,
        context={"reason": reason, "operator_user_ids": operator_user_ids},
    )
    item.status = ReconciliationStatus.RESOLVED.value
    item.resolved_by = actor
    item.resolved_at = now_second()
    item.reason = f"{item.reason}; {text_reason}" if item.reason else text_reason
    if checked_extra:
        item.form_extra = {**(item.form_extra or {}), **checked_extra}
    item.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.RECONCILIATION_RESOLVE,
        entity_type="reconciliation",
        entity_id=str(item.id),
        actor=actor,
        after={"status": item.status, "resolved_by": actor},
        reason=text_reason,
    )
    upsert_operation_operators(
        session,
        entity_type="reconciliation",
        entity_id=item.id,
        operation_key="RESOLVE",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return item
