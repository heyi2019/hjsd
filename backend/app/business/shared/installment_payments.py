"""订单编辑和分期业务共用的实收流水判定。"""
from sqlalchemy import and_, select
from sqlalchemy.orm import aliased

from app.domain.trade_models.cashflow import Cashflow


def reversed_cashflow_condition():
    """历史冲销原流水保留于明细，不计入实收。"""
    reversal = aliased(Cashflow)
    return select(reversal.id).where(
        reversal.source_type == "REVERSAL", reversal.source_id == Cashflow.flow_no,
        reversal.deleted_at.is_(None),
    ).exists()


def valid_payment_condition():
    return and_(
        Cashflow.source_type == "INSTALLMENT", Cashflow.category == "INSTALLMENT_PAYMENT",
        Cashflow.direction == "IN", Cashflow.deleted_at.is_(None), ~reversed_cashflow_condition(),
    )
