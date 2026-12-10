"""押金派生流水的共同账簿与来源规则。"""
from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.domain.enums import AccountingAttribute, CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.numbering import allocate_flow_no


def new_deposit_flow(
    session: Session, deposit: Deposit, *, direction: str, category: str,
    amount: Decimal, occurred_on: date, note: str | None, actor: str,
) -> Cashflow:
    return Cashflow(
        flow_no=allocate_flow_no(session, direction),
        pool_id=deposit.pool_id,
        occurred_on=occurred_on,
        ledger_type=deposit.ledger_type,
        accounting_attribute=AccountingAttribute.DEPOSIT.value,
        category=category,
        direction=direction,
        amount=amount,
        order_id=deposit.source_order_id,
        source_type=CashflowSourceType.DEPOSIT.value,
        source_id=str(deposit.id),
        note=note,
        created_by=actor,
        updated_by=actor,
    )
