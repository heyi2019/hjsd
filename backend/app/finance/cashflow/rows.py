"""资金流水统一明细结构。"""
from typing import Any

from sqlalchemy import Row

from app.domain.trade_models.cashflow import Cashflow
from app.shared.orders.order_amounts import is_deposit_loss_flow


def flow_row(flow: Cashflow | Row, order_no: str | None) -> dict[str, Any]:
    """明细行的统一结构；列表与工作室面板共用，避免两处字段慢慢漂移。"""
    source = flow.source_type
    return {
        "id": flow.id,
        "flow_no": flow.flow_no,
        "pool_id": flow.pool_id,
        "occurred_on": flow.occurred_on,
        "occurred_at": flow.created_at,
        "ledger_type": flow.ledger_type,
        "accounting_attribute": flow.accounting_attribute,
        "category": flow.category,
        "direction": flow.direction,
        "amount": flow.amount,
        "is_reclassification": is_deposit_loss_flow(accounting_attribute=flow.accounting_attribute,
                                                     direction=flow.direction, category=flow.category),
        "source_type": flow.source_type,
        "entry_source": flow.entry_source,
        "source_id": flow.source_id,
        "reviewed_by": flow.reviewed_by,
        "reviewed_at": flow.reviewed_at,
        "order_id": flow.order_id,
        "order_no": order_no,
        "source": source,
        "note": flow.note,
        "form_extra": flow.form_extra,
        "operator": flow.created_by,
        "operator_user_ids": flow.operator_user_ids,
    }
