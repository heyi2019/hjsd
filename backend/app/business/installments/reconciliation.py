"""分期收款及处置前，对锁定的合约、期次和有效收款做一致性核对。"""
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.shared.installment_payments import valid_payment_condition
from app.core.errors import Validation
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable


def reconcile_installment(
    session: Session, item: Installment, *, require_collected: bool = False,
) -> list[InstallmentSchedule]:
    """只读核对，不根据旧快照补收、修账或重建缺失的计划。调用方先锁订单和合约。"""
    rows = list(session.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id,
    ).order_by(InstallmentSchedule.period_no).with_for_update().execution_options(populate_existing=True)))
    # 旧单零首付时允许没有第 0 期，其余期号必须连续、金额符合合约（含末期尾差）。
    start = 0 if item.down_payment or (rows and rows[0].period_no == 0) else 1
    if not rows or item.periods < 1 or len(rows) != item.periods + 1 - start:
        raise Validation("分期还款计划不完整，请先核对合约及期次")
    for number, row in enumerate(rows, start):
        due = item.down_payment if number == 0 else item.per_period
        if number == item.periods:
            due += item.final_period_adjustment or Decimal("0")
        if (row.period_no != number or row.due_amount != due
                or row.received_amount + row.waived_amount > row.due_amount):
            raise Validation("分期计划与合约不一致，请先核对期号和应收金额")
    if (sum(row.waived_amount for row in rows) != item.waived_amount
            or sum(row.received_amount for row in rows) != item.paid_amount or item.bad_debt_amount):
        raise Validation("分期期次金额不一致，请先核对实收、减免及坏账")
    paid = session.scalar(select(func.sum(Cashflow.amount)).where(
        valid_payment_condition(), Cashflow.order_id == item.order_id, Cashflow.source_id == item.inst_no,
    )) or Decimal("0")
    if paid != item.paid_amount:
        raise Validation("合约实收与有效资金流水不一致，请先核对收款记录")
    if require_collected and paid != total_receivable(item):
        raise Validation("合约仍有未收款项，请先核对期次金额")
    return rows
