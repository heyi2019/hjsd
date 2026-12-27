"""订单编辑和分期业务共用的还款计划、实收流水和逐期归属核对。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import and_, select
from sqlalchemy.orm import Session, aliased

from app.business.shared.installments.operation_keys import payment_key
from app.core.errors import Validation
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.shared.orders.installment_amounts import total_receivable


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


def lock_schedule(session: Session, item: Installment) -> list[InstallmentSchedule]:
    """订单与合约已锁定后，按期次顺序读取最新计划。"""
    return list(session.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == item.id,
    ).order_by(InstallmentSchedule.period_no).with_for_update().execution_options(populate_existing=True)))


def checked_schedule(
    session: Session, item: Installment, *, locked_rows: list[InstallmentSchedule] | None = None,
) -> list[InstallmentSchedule]:
    """核对更正前的原始计划，复用本事务已锁定的期次。"""
    rows = lock_schedule(session, item) if locked_rows is None else locked_rows
    # 旧单零首付时允许没有第 0 期，其余期号必须连续、金额符合合约（含末期尾差）。
    start = 0 if item.down_payment or (rows and rows[0].period_no == 0) else 1
    if not rows or item.periods < 1 or len(rows) != item.periods + 1 - start:
        raise Validation("分期还款计划不完整，请先核对合约及期次")
    for number, row in enumerate(rows, start):
        due = item.down_payment if number == 0 else item.per_period
        if number == item.periods:
            due += item.final_period_adjustment or Decimal("0")
        if (row.installment_id != item.id or row.period_no != number or row.due_amount != due
                or row.received_amount + row.waived_amount > row.due_amount):
            raise Validation("分期计划与合约不一致，请先核对期号和应收金额")
    debt = total_receivable(item) - item.paid_amount if item.status == "CLOSED" else Decimal("0")
    if (sum(row.waived_amount for row in rows) != item.waived_amount
            or sum(row.received_amount for row in rows) != item.paid_amount or item.bad_debt_amount != debt):
        raise Validation("分期期次金额不一致，请先核对实收、减免及坏账")
    return rows


def checked_payment_links(
    session: Session, item: Installment, rows: list[InstallmentSchedule], amounts: dict[str, Decimal],
    *, for_edit: bool = False,
) -> dict[str, tuple[int, BusinessOperationOperator]]:
    """按有效流水的更正前金额核对本期实收。无分笔关联的旧款仅校验合计，不猜期次。"""
    if not amounts:
        return {}
    query = select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == item.inst_no,
        BusinessOperationOperator.operation_key.like("PAY:%"),
    )
    if for_edit:
        query = query.with_for_update().execution_options(populate_existing=True)
    received = {row.period_no: row.received_amount for row in rows}
    totals = defaultdict(Decimal)
    links = {}
    for op in session.scalars(query):
        key = payment_key(op.operation_key)
        period, flow_no = key.period_no, key.flow_no
        if period is None or flow_no is None or flow_no not in amounts:
            continue
        if flow_no in links or period not in received:
            raise Validation("无法唯一定位分期收款期次，请先核对收款动作")
        links[flow_no] = period, op
        totals[period] += amounts[flow_no]
    if for_edit and len(links) != len(amounts):
        raise Validation("无法唯一定位分期收款期次，请先核对收款动作")
    # 已关联的实收不得超出该期快照。分笔资料完整时，各期金额必须完全一致。
    if any(totals[number] > paid or (len(links) == len(amounts) and totals[number] != paid)
           for number, paid in received.items()):
        raise Validation("分期收款动作与期次累计不一致，请先核对收款记录")
    return links
