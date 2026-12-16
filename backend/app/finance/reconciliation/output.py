"""资金对账响应装配。"""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.cashflow import Reconciliation
from app.finance.reconciliation.reconciliation_schemas import CalibrationCorrectionOut, ReconciliationOut
from app.shared.operation_operators import list_operation_operators
from app.shared.user_identity import actor_display_names


def _reconciliation_out(
    item: Reconciliation, db: Session, *,
    operation_operators: list[BusinessOperationOperator] | None = None,
    corrections: list[CalibrationCorrectionOut] | None = None,
    creator_names: dict[str, str] | None = None,
) -> ReconciliationOut:
    if operation_operators is None:
        operation_operators = list_operation_operators(
            db, entity_type="reconciliation", entity_id=item.id
        )
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    return ReconciliationOut.model_validate(
        {
            **vars(item),
            "corrections": corrections or [],
            "created_at": item.created_at,
            "operator": creator_names.get(item.created_by, item.created_by),
            "operation_operators": operation_operators,
        }
    )


