"""按收款动作定位期次，重算本次更正涉及的合约与应收。"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import (
    Installment, InstallmentSchedule, PendingInstallmentCancellation, PendingInstallmentPayment,
)
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.orders.installment_amounts import total_receivable
from app.shared.orders.installment_overdue import period_is_overdue


def sync_installment_amounts(db: Session, order: Order, number: str, flows: list[Cashflow],
                             originals: dict[str, Decimal], actor: str) -> None:
    contract = db.scalar(select(Installment).where(
        Installment.order_id == order.id, Installment.inst_no == number,
    ).with_for_update().execution_options(populate_existing=True))
    if contract is None:
        raise Validation("分期合约与订单不匹配")
    payments = [f for f in flows if f.category == "INSTALLMENT_PAYMENT"]
    refunds = [f for f in flows if f.category == "REFUND"]
    if (any(f.direction != "IN" for f in payments) or any(f.direction != "OUT" for f in refunds)
            or len(refunds) > 1 or (refunds and contract.status != "CANCELLED")
            or sum(originals.get(f.flow_no, f.amount) for f in payments) != contract.paid_amount):
        raise Validation("分期合约与收退款流水不一致")
    paid = sum((f.amount for f in payments), Decimal("0"))
    refund = refunds[0].amount if refunds else Decimal("0")
    cancellations = db.scalars(select(PendingInstallmentCancellation).where(
        PendingInstallmentCancellation.installment_id == contract.id,
        PendingInstallmentCancellation.cancelled.is_(False),
    ).with_for_update()).all()
    for request in cancellations:
        if request.completed_result is None and (request.refund_amount or 0) > paid:
            raise Validation("待关联退款不能超过更正后的已收款")
        if request.completed_result is not None and refunds and refunds[0].flow_no in originals:
            if request.refund_pool_id != refunds[0].pool_id or request.refund_amount != originals[refunds[0].flow_no]:
                raise Validation("分期退款与已完成的取消申请不一致")
            request.refund_amount = refund
            request.completed_result = {**request.completed_result, "refund_amount": str(refund)}
            request.updated_by = actor
    if refund > paid:
        raise Validation("退款金额不能超过已收款金额")
    periods = db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == contract.id,
    ).order_by(InstallmentSchedule.id).with_for_update().execution_options(populate_existing=True)).all()
    if sum(p.received_amount for p in periods) != contract.paid_amount:
        raise Validation("期次实收与合约累计不一致")
    keys = db.scalars(select(BusinessOperationOperator.operation_key).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == number,
        BusinessOperationOperator.operation_key.like("PAY:%"),
    )).all()
    links = defaultdict(list)
    for key in keys:
        parts = key.split(":", 2)
        if len(parts) == 3 and parts[1].isdecimal():
            links[parts[2]].append(int(parts[1]))
    pending = db.scalars(select(PendingInstallmentPayment).where(
        PendingInstallmentPayment.installment_id == contract.id, PendingInstallmentPayment.pool_id.is_(None),
        PendingInstallmentPayment.cancelled.is_(False),
    )).all()
    deltas = defaultdict(Decimal)
    linked_totals = defaultdict(Decimal)
    for flow in payments:
        if len(links[flow.flow_no]) == 1:
            linked_totals[links[flow.flow_no][0]] += originals.get(flow.flow_no, flow.amount)
        if flow.flow_no not in originals:
            continue
        matches = links[flow.flow_no]
        if len(matches) != 1 or not any(p.period_no == matches[0] for p in periods):
            raise Validation("无法唯一定位分期收款期次，请先核对收款动作")
        deltas[matches[0]] += flow.amount - originals[flow.flow_no]
    before = {"paid": str(contract.paid_amount), "status": contract.status,
              "refund": str(originals.get(refunds[0].flow_no, refund) if refunds else refund)}
    for period in periods:
        if period.period_no not in deltas:
            continue
        if linked_totals[period.period_no] > period.received_amount:
            raise Validation("分期收款动作与期次累计不一致")
        received = period.received_amount + deltas[period.period_no]
        reserved = sum(p.amount for p in pending if p.schedule_id == period.id)
        if received <= 0 or received + period.waived_amount + reserved > period.due_amount:
            raise Validation(f"第 {period.period_no} 期实收不合法或超过本期可收金额")
        period.received_amount = received
        if received + period.waived_amount == period.due_amount:
            period.status = "PAID"
        else:
            period.status = "OVERDUE" if period_is_overdue(period, date.today()) else "PARTIAL"
    due = total_receivable(contract)
    if paid + sum(p.amount for p in pending) > due:
        raise Validation("已收款与待关联收款合计超过合约应收")
    if contract.status == "DELIVERED" and paid != due:
        raise Validation("已交付合约必须维持结清，请同时核对其他收款")
    if contract.status == "CLOSED":
        contract.bad_debt_amount = due - paid
    elif contract.status in {"PENDING", "ACTIVE", "OVERDUE", "SETTLED"}:
        overdue = any(period_is_overdue(p, date.today()) for p in periods)
        contract.status = "SETTLED" if paid == due else "OVERDUE" if overdue else "ACTIVE"
    contract.paid_amount = paid
    contract.updated_by = actor
    record_audit(db, action="ORDER_UPDATE", entity_type="installment", entity_id=number, actor=actor,
                 before=before, after={"paid": str(paid), "status": contract.status, "refund": str(refund)})
