"""跨业务域共用的工资流水识别。"""
from sqlalchemy import and_, or_, select
from sqlalchemy.orm import aliased

from app.domain.enums import CashflowSourceType
from app.domain.payroll import PayrollPayment
from app.domain.trade_models.cashflow import Cashflow


def payroll_flow_links():
    """发放和扣款共用流水关联，已作废的历史凭证仍属工资。"""
    payment = PayrollPayment
    fields = payment.statement_id, payment.id.label("payment_id"), payment.voided_at
    return select(payment.cashflow_id.label("flow_id"), *fields).union_all(
        select(payment.deduction_cashflow_id, *fields).where(payment.deduction_cashflow_id.is_not(None))
    ).subquery()


def payroll_flow_filter(flow=Cashflow):
    """来源标记和两类发放关联任一命中即为工资，不能按科目名称推断。"""
    return or_(flow.entry_source.is_not_distinct_from("PAYROLL"),
               flow.id.in_(select(payroll_flow_links().c.flow_id)))


def payroll_reversal_filter():
    original = aliased(Cashflow)
    return and_(Cashflow.source_type == CashflowSourceType.REVERSAL.value,
                select(original.id).where(original.flow_no == Cashflow.source_id,
                                          original.team_id.is_not_distinct_from(Cashflow.team_id),
                                          payroll_flow_filter(original)).exists())
