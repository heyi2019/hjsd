"""分期收款及处置前，对锁定的合约、期次和有效收款做一致性核对。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.shared.installments.payments import checked_payment_links, checked_schedule, valid_payment_condition
from app.core.errors import Validation
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable


def reconcile_installment(
    session: Session, item: Installment, *, locked_rows: list[InstallmentSchedule] | None,
    require_collected: bool = False, cancelled_on: date | None = None,
) -> list[InstallmentSchedule]:
    """只读核对，不根据旧快照补收、修账或重建缺失的计划。调用方先锁订单和合约。"""
    # 终止时先核实实际可退款金额及日期，保留历史合约的对账错误提示。
    flows = session.execute(select(Cashflow.flow_no, Cashflow.amount, Cashflow.occurred_on).where(
        valid_payment_condition(), Cashflow.order_id == item.order_id, Cashflow.source_id == item.inst_no,
    ))
    amounts = {}
    after_cancellation = False
    for number, amount, paid_on in flows:
        amounts[number] = amount
        if cancelled_on is not None and paid_on > cancelled_on:
            after_cancellation = True
    paid = sum(amounts.values(), Decimal("0"))
    if paid != item.paid_amount:
        if cancelled_on is not None:
            raise Validation("分期收款记录与资金流水不一致，请先核对后再取消", details={"installment_id": item.id})
        raise Validation("合约实收与有效资金流水不一致，请先核对收款记录")
    if after_cancellation:
        raise Validation("终止日期不能早于已登记的收款日期")
    rows = checked_schedule(session, item, locked_rows=locked_rows)
    checked_payment_links(session, item, rows, amounts)
    if require_collected and paid != total_receivable(item):
        raise Validation("合约仍有未收款项，请先核对期次金额")
    return rows
