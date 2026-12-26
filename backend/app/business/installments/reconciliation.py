"""分期收款及处置前，对锁定的合约、期次和有效收款做一致性核对。"""
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.shared.installment_payments import checked_payment_links, checked_schedule, valid_payment_condition
from app.core.errors import Validation
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable


def reconcile_installment(
    session: Session, item: Installment, *, locked_rows: list[InstallmentSchedule] | None,
    require_collected: bool = False,
) -> list[InstallmentSchedule]:
    """只读核对，不根据旧快照补收、修账或重建缺失的计划。调用方先锁订单和合约。"""
    rows = checked_schedule(session, item, locked_rows=locked_rows)
    amounts = dict(session.execute(select(Cashflow.flow_no, Cashflow.amount).where(
        valid_payment_condition(), Cashflow.order_id == item.order_id, Cashflow.source_id == item.inst_no,
    )).all())
    paid = sum(amounts.values(), Decimal("0"))
    if paid != item.paid_amount:
        raise Validation("合约实收与有效资金流水不一致，请先核对收款记录")
    checked_payment_links(session, item, rows, amounts)
    if require_collected and paid != total_receivable(item):
        raise Validation("合约仍有未收款项，请先核对期次金额")
    return rows
