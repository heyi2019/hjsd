"""资金对账响应装配。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.cashflow import Reconciliation
from app.finance.reconciliation.reconciliation_schemas import CalibrationCorrectionOut, ReconciliationOut
from app.shared.operation_operators import list_operation_operators
from app.shared.user_identity import actor_display_names


def reason_history(db: Session, items: list[Reconciliation]) -> dict[int, dict[str, str | None]]:
    if not items:
        return {}
    actions = (AuditAction.RECONCILIATION_CREATE, AuditAction.RECONCILIATION_RESOLVE)
    rows = db.execute(select(AuditLog.entity_id, AuditLog.action, AuditLog.reason).where(
        AuditLog.entity_type == "reconciliation", AuditLog.entity_id.in_([str(item.id) for item in items]),
        AuditLog.action.in_(actions)).order_by(AuditLog.id))
    history = {}
    for key, action, reason in rows:
        history.setdefault(int(key), {})[action] = reason
    return history


def _reconciliation_out(
    item: Reconciliation, db: Session, *,
    operation_operators: list[BusinessOperationOperator] | None = None,
    reasons: dict[str, str | None] | None = None,
    corrections: list[CalibrationCorrectionOut] | None = None,
    creator_names: dict[str, str] | None = None,
) -> ReconciliationOut:
    if operation_operators is None:
        operation_operators = list_operation_operators(
            db, entity_type="reconciliation", entity_id=item.id
        )
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    if reasons is None:
        reasons = reason_history(db, [item]).get(item.id, {})
    create, resolve = AuditAction.RECONCILIATION_CREATE, AuditAction.RECONCILIATION_RESOLVE
    registration = reasons.get(create)
    resolution = None if item.adjust_balance else reasons.get(resolve)
    legacy = None
    if item.adjust_balance or item.status == "OPEN":
        registration = registration or item.reason
    elif item.reason and item.reason not in (registration, resolution) and not (
        registration and resolution and item.reason == f"{registration}; {resolution}"
    ):
        legacy = item.reason
    return ReconciliationOut.model_validate(
        {
            **vars(item),
            "registration_reason": registration, "resolution_reason": resolution, "historical_reason": legacy,
            "corrections": corrections or [],
            "created_at": item.created_at,
            "operator": creator_names.get(item.created_by, item.created_by),
            "operation_operators": operation_operators,
        }
    )


