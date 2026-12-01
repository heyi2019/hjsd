"""资金划转响应装配。"""
from __future__ import annotations

from sqlalchemy.orm import Session

from app.finance.transfers.transfer_schemas import TransferOut
from app.finance.cashflow.output import cashflow_models_out
from app.shared.operation_operators import list_operation_operators


def _transfer_out(db: Session, result: dict) -> TransferOut:
    flows = result["cashflows"]
    first_flow = min(flows, key=lambda flow: flow.created_at)
    return TransferOut(
        transfer_id=result["transfer_id"],
        source_pool_id=result["source_pool_id"],
        target_pool_id=result["target_pool_id"],
        amount=result["amount"],
        occurred_on=result["occurred_on"],
        created_at=first_flow.created_at,
        operator=first_flow.created_by,
        operation_operators=list_operation_operators(
            db, entity_type="transfer", entity_id=result["transfer_id"]
        ),
        cashflows=cashflow_models_out(db, flows),
    )
