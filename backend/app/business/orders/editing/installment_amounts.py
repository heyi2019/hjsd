"""按收款动作定位期次，重算本次更正涉及的合约与应收。"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.shared.installment_dates import validate_recovery_overdue
from app.business.shared.installment_reopen import last_reopened_id, retire_settlement_actions
from app.business.shared.order_detail.timestamps import business_timestamp
from app.core.errors import Validation
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import (
    Installment, InstallmentDisposition, InstallmentSchedule,
)
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.orders.installment_amounts import total_receivable
from app.shared.orders.installment_overdue import period_is_overdue


def sync_installment_amounts(db: Session, order: Order, number: str, flows: list[Cashflow],
                             originals: dict[str, Decimal], actor: str, payment_fields: dict[str, set[str]]) -> None:
    contract = db.scalar(select(Installment).where(
        Installment.order_id == order.id, Installment.inst_no == number,
    ).with_for_update().execution_options(populate_existing=True))
    if contract is None:
        raise Validation("分期合约与订单不匹配")
    payments = [f for f in flows if f.category == "INSTALLMENT_PAYMENT"]
    if contract.status == "CANCELLED" and not any(f.category == "REFUND" for f in flows):
        cancelled_at = db.scalar(select(BusinessOperationOperator.occurred_at).where(
            BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == number,
            BusinessOperationOperator.operation_key == "CANCEL",
        ))
        if cancelled_at and any(flow.occurred_on > cancelled_at.date() for flow in payments):
            raise Validation("分期终止日期不能早于已登记的收款日期")
    refunds = [f for f in flows if f.category == "REFUND"]
    if (any(f.direction != "IN" for f in payments) or any(f.direction != "OUT" for f in refunds)
            or len(refunds) > 1 or (refunds and contract.status != "CANCELLED")
            or sum(originals.get(f.flow_no, f.amount) for f in payments) != contract.paid_amount):
        raise Validation("分期合约与收退款流水不一致")
    paid = sum((f.amount for f in payments), Decimal("0"))
    refund = refunds[0].amount if refunds else Decimal("0")
    if refunds and any(flow.occurred_on > refunds[0].occurred_on for flow in payments):
        raise Validation("分期退款日期不能早于收款日期")
    if refund > paid:
        raise Validation("退款金额不能超过已收款金额")
    periods = db.scalars(select(InstallmentSchedule).where(
        InstallmentSchedule.installment_id == contract.id,
    ).order_by(InstallmentSchedule.id).with_for_update().execution_options(populate_existing=True)).all()
    if sum(p.received_amount for p in periods) != contract.paid_amount:
        raise Validation("期次实收与合约累计不一致")
    operations = db.scalars(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == number,
        BusinessOperationOperator.operation_key.like("PAY:%"),
    ).with_for_update().execution_options(populate_existing=True)).all()
    links = defaultdict(list)
    by_flow = {}
    dated_periods = set()
    for operation in operations:
        parts = operation.operation_key.split(":", 2)
        if len(parts) == 3 and parts[1].isdecimal():
            links[parts[2]].append(int(parts[1]))
            by_flow[parts[2]] = operation
    deltas = defaultdict(Decimal)
    linked_totals = defaultdict(Decimal)
    for flow in payments:
        if len(links[flow.flow_no]) == 1:
            linked_totals[links[flow.flow_no][0]] += originals.get(flow.flow_no, flow.amount)
        matches = links[flow.flow_no]
        if len(matches) != 1 or not any(p.period_no == matches[0] for p in periods):
            raise Validation("无法唯一定位分期收款期次，请先核对收款动作")
        if flow.flow_no not in originals:
            continue
        fields = payment_fields.get(flow.flow_no)
        if fields:
            operation = by_flow[flow.flow_no]
            if "operator_user_ids" in fields:
                operation.operator_user_ids = flow.operator_user_ids or []
            if "occurred_at" in fields:
                operation.occurred_at = business_timestamp(flow.occurred_on, flow.created_at)
                dated_periods.add(matches[0])
            operation.updated_by = actor
        if flow.amount != originals[flow.flow_no]:
            deltas[matches[0]] += flow.amount - originals[flow.flow_no]
    for period in periods:
        if period.period_no in dated_periods:
            if linked_totals[period.period_no] != period.received_amount:
                raise Validation("历史收款期次不完整，无法更正收款时间")
            period.received_on = max(f.occurred_on for f in payments if links[f.flow_no] == [period.period_no])
    if not deltas and not any(f.flow_no in originals for f in refunds):
        return
    link = {"order_no": order.order_no, "inst_no": number,
            "flow_nos": [f.flow_no for f in flows if f.flow_no in originals]}
    before = {**link, "paid": str(contract.paid_amount), "status": contract.status,
              "refund": str(originals.get(refunds[0].flow_no, refund) if refunds else refund)}
    for period in periods:
        if period.period_no not in deltas:
            continue
        if linked_totals[period.period_no] != period.received_amount:
            raise Validation("分期收款动作与期次累计不一致")
        received = period.received_amount + deltas[period.period_no]
        if received <= 0 or received + period.waived_amount > period.due_amount:
            raise Validation(f"第 {period.period_no} 期实收不合法或超过本期可收金额")
        period.received_amount = received
        if received + period.waived_amount == period.due_amount:
            period.status = "PAID"
        else:
            period.status = "OVERDUE" if period_is_overdue(period, date.today()) else "PARTIAL"
    due = total_receivable(contract)
    if paid > due:
        raise Validation("已收款超过合约应收")
    if contract.status == "DELIVERED" and paid != due:
        raise Validation("已交付合约必须维持结清，请同时核对其他收款")
    if contract.status == "CLOSED":
        recovery_day = db.scalar(select(InstallmentDisposition.occurred_on).where(
            InstallmentDisposition.installment_id == contract.id, InstallmentDisposition.action == "RECOVER",
        ))
        if recovery_day is None or paid >= due:
            raise Validation("已回收合约必须保留有效回收记录且仍有未收款项")
        # 即使仍有未到期余额，也不能通过金额更正补齐回收当日全部逾期期次。
        db.flush()
        validate_recovery_overdue(db, contract, recovery_day)
        contract.bad_debt_amount = due - paid
    elif contract.status in {"PENDING", "ACTIVE", "OVERDUE", "SETTLED"}:
        reopened = paid < due if contract.status == "SETTLED" else bool(last_reopened_id(db, number))
        if reopened and retire_settlement_actions(db, contract, actor):
            contract.status = "DEFAULTED"
        else:
            overdue = any(period_is_overdue(p, date.today()) for p in periods)
            contract.status = "SETTLED" if paid == due else "OVERDUE" if overdue else "ACTIVE"
    contract.paid_amount = paid
    contract.updated_by = actor
    record_audit(db, action="ORDER_UPDATE", entity_type="installment", entity_id=number, actor=actor,
                 before=before, after={**link, "paid": str(paid), "status": contract.status, "refund": str(refund)})
