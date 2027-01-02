"""旧库和触发器不完整的库按原流水读取。"""
from sqlalchemy import select, text

from app.domain.trade_models.cashflow_totals import TOTALS_READY


def totals_ready(session, *, studio=False):
    if session.get_bind().dialect.name != "postgresql":
        return False
    check = TOTALS_READY
    if studio:
        # 旧工资凭证可能通过发放单关联，却没有 PAYROLL 标记。此时不能按实际日提前汇总。
        check += """ AND NOT EXISTS (
            SELECT 1 FROM payroll_payments p
            JOIN cashflow c ON c.id IN (p.cashflow_id, p.deduction_cashflow_id)
            WHERE c.ledger_type='STUDIO' AND c.source_type='MANUAL'
            AND c.entry_source IS DISTINCT FROM 'PAYROLL' AND c.deleted_at IS NULL)"""
    return session.scalar(select(text(check)))
