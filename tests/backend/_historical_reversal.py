"""Construct legacy rows for read-compatibility tests, without exposing a write path."""
from app.domain.trade_models.cashflow import Cashflow
from app.shared.numbering import allocate_flow_no


def historical_reversal(session, cashflow_id, *, reversed_on, actor, reason, **_unused):
    original = session.get(Cashflow, cashflow_id)
    direction = "OUT" if original.direction == "IN" else "IN"
    row = Cashflow(
        flow_no=allocate_flow_no(session, direction), pool_id=original.pool_id,
        occurred_on=reversed_on, ledger_type=original.ledger_type,
        accounting_attribute="REVERSAL", category="REVERSAL", direction=direction,
        amount=original.amount, source_type="REVERSAL", source_id=original.flow_no,
        order_id=original.order_id, reversal_reason=reason, note=f"冲销 {original.flow_no}",
        created_by=actor, updated_by=actor,
    )
    session.add(row)
    session.flush()
    return row
