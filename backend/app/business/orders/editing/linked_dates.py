"""沿用订单改期事务和日期差，同步押金、分期回收、返点与操作人账期。"""
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.shared.installments.operation_keys import operation_action, payment_key
from app.business.shared.order_detail.timestamps import business_timestamp
from app.business.shared.recovered_sale import reconcile_resale
from app.core.security import CurrentUser
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord
from app.domain.trade_models.installment import Installment, InstallmentDisposition, InstallmentSchedule
from app.domain.trade_models.order import Order, OrderEvent

from .recovery_dates import shift_recovery_entry, shift_source_recovery


def shift_deposits(deposits: list[Deposit], shift: timedelta, actor: str) -> None:
    for deposit in deposits:
        for field in ("paid_on", "expected_release_on", "released_on", "lost_on"):
            value = getattr(deposit, field)
            if value is not None:
                setattr(deposit, field, value + shift)
        deposit.updated_by = actor



def shift_installments(
    session: Session, order: Order, contracts: list[Installment], events: list[OrderEvent],
    shift: timedelta, actor: str, user: CurrentUser | None,
) -> int:
    for contract in contracts:
        if contract.delivered_on is not None:
            contract.delivered_on += shift
            contract.updated_by = actor
    if contracts:
        schedules = session.scalars(select(InstallmentSchedule).where(
            InstallmentSchedule.installment_id.in_([contract.id for contract in contracts]),
            InstallmentSchedule.received_on.is_not(None),
        ).with_for_update().execution_options(populate_existing=True)).all()
        for schedule in schedules:
            schedule.received_on += shift

    # 分期坏账按回收处置日（InstallmentDisposition.occurred_on）归期；
    # 只平移事件与流水会让坏账留在旧月份，跨期口径撕裂。
    dispositions = session.scalars(
        select(InstallmentDisposition)
        .join(Installment, Installment.id == InstallmentDisposition.installment_id)
        .where(Installment.order_id == order.id, InstallmentDisposition.action == "RECOVER")
    ).all()
    for disposition in dispositions:
        if disposition.occurred_on is not None:
            shift_recovery_entry(session, disposition, disposition.occurred_on + shift, actor, user)
    recovered_buy = next((e for e in events if e.source_type == "INSTALLMENT_RECOVERY" and e.is_posted), None)
    if recovered_buy is not None:
        shift_source_recovery(session, order, recovered_buy.occurred_on, actor, user)
        session.flush()
        reconcile_resale(session, order, actor)
    return len(dispositions)


def shift_rebates(session: Session, order: Order, shift: timedelta, actor: str) -> int:
    # 同步登记日期与上方已平移的返点事件、收入流水，保持三者归期一致。
    rebates = session.scalars(
        select(RebateRecord).where(RebateRecord.source_order_id == order.id)
    ).all()
    for rebate in rebates:
        if rebate.collected_on is not None:
            rebate.collected_on = rebate.collected_on + shift
            rebate.updated_by = actor
    return len(rebates)


def shift_operations(session: Session, contracts: list[Installment], deposits: list[Deposit],
                      flows: list[Cashflow], shift: timedelta, actor: str) -> None:
    """有流水的动作取已平移的业务日。保留原登记时分，展期、减免审计时间不变。"""
    numbers = {item.inst_no for item in contracts}
    deposit_ids = {str(item.id) for item in deposits}
    rows = session.scalars(select(BusinessOperationOperator).where(
        ((BusinessOperationOperator.entity_type == "installment") & BusinessOperationOperator.entity_id.in_(numbers))
        | ((BusinessOperationOperator.entity_type == "deposit") & BusinessOperationOperator.entity_id.in_(deposit_ids))
    ).with_for_update()).all()
    payments = {}
    days = {}
    for flow in flows:
        if flow.source_type == "INSTALLMENT":
            if flow.category == "INSTALLMENT_PAYMENT":
                payments[flow.source_id, flow.flow_no] = flow.occurred_on
            elif flow.category == "REFUND":
                days["installment", flow.source_id, "CANCEL"] = flow.occurred_on
        elif flow.source_type == "DEPOSIT":
            key = {"DEPOSIT_HOLD": "CREATE", "DEPOSIT_RELEASE": "RELEASE", "DEPOSIT_CANCEL": "CANCEL"}.get(flow.category, "LOSS")
            days["deposit", flow.source_id, key] = flow.occurred_on
    for row in rows:
        action = operation_action(row.operation_key)
        if action not in {"CREATE", "PAY", "CANCEL", "RELEASE", "LOSS", "DELIVER", "RECOVER", "SETTLE", "CONFIRM_RECOVERY"}:
            continue
        day = days.get((row.entity_type, row.entity_id, action))
        if action == "PAY" and (flow_no := payment_key(row.operation_key).flow_no):
            day = payments.get((row.entity_id, flow_no))
        row.occurred_at = business_timestamp(day, row.occurred_at) if day else row.occurred_at + shift
        row.updated_by = actor
