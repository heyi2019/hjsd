"""独立业务费用仅用于运营费用统计，不进入工作室净收支或订单利润。"""
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import aliased

from app.domain.enums import AccountingAttribute, CashflowLedgerType, CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.finance.cashflow.reads.studio_scope import studio_capital_filter


def _excluded(flow):
    return or_(
        studio_capital_filter(flow),
        flow.source_type.in_((CashflowSourceType.DEPOSIT.value, CashflowSourceType.TRANSFER.value)),
        flow.accounting_attribute.in_((AccountingAttribute.DEPOSIT.value, AccountingAttribute.INTERNAL_TRANSFER.value)),
    )


def _operating_expense(flow):
    return and_(
        flow.order_id.is_(None),
        flow.deleted_at.is_(None),
        flow.ledger_type != CashflowLedgerType.STUDIO.value,
        flow.direction == Direction.OUT.value,
        ~_excluded(flow),
        flow.source_type.notin_((CashflowSourceType.ORDER_EVENT.value, CashflowSourceType.REVERSAL.value)),
        or_(flow.accounting_attribute == AccountingAttribute.OPERATING_EXPENSE.value,
            flow.category == "OPERATING_COST"),
    )


def independent_expenses(session, start, end, pools):
    original = aliased(Cashflow)
    reversal = Cashflow.source_type == CashflowSourceType.REVERSAL.value
    expense = _operating_expense(Cashflow)
    refund = and_(reversal, _operating_expense(original))
    value = case((expense, Cashflow.amount), else_=-Cashflow.amount)
    stmt = (select(Cashflow.occurred_on, func.sum(value))
            .outerjoin(original, and_(reversal, original.flow_no == Cashflow.source_id,
                                      original.team_id.is_not_distinct_from(Cashflow.team_id)))
            .where(Cashflow.order_id.is_(None), Cashflow.deleted_at.is_(None),
                   Cashflow.ledger_type != CashflowLedgerType.STUDIO.value,
                   Cashflow.entry_source.is_distinct_from("PAYROLL"), original.entry_source.is_distinct_from("PAYROLL"),
                   or_(expense, refund)).group_by(Cashflow.occurred_on))
    if start:
        stmt = stmt.where(Cashflow.occurred_on >= start)
    if end:
        stmt = stmt.where(Cashflow.occurred_on <= end)
    if pools is not None:
        stmt = stmt.where(Cashflow.pool_id.in_(pools))
    return session.execute(stmt)
