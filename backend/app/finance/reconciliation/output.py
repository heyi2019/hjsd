"""资金对账响应装配。"""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.cashflow import Reconciliation
from app.finance.reconciliation_schemas import ReconciliationOut
from app.shared.operation_operators import list_operation_operators


def _reconciliation_out(
    item: Reconciliation, db: Session, *,
    operation_operators: list[BusinessOperationOperator] | None = None,
) -> ReconciliationOut:
    if operation_operators is None:
        operation_operators = list_operation_operators(
            db, entity_type="reconciliation", entity_id=item.id
        )
    return ReconciliationOut.model_validate(
        {
            **vars(item),
            "created_at": item.created_at,
            "operator": item.created_by,
            "operation_operators": operation_operators,
        }
    )


