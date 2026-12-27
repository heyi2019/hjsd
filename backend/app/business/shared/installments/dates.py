"""分期售出、实收和结清的业务日期，供收款、终止及交付共用。"""
from collections.abc import Sequence
from datetime import date

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.time import now_second
from app.domain.enums import AuditAction, EventType, SaleMode
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import OrderEvent
from app.shared.orders.installment_overdue import period_is_overdue

from app.business.shared.installments.payments import valid_payment_condition
from app.business.shared.installments.reopen import last_reopened_id


def validate_sale_date(session: Session, item: Installment, day: date, field: str, label: str) -> None:
    # 取消再售时按事件登记顺序定位本次售出。无售出事件的历史合约不推测日期。
    sold_on = session.scalar(select(OrderEvent.occurred_on).where(
        OrderEvent.order_id == item.order_id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type == EventType.SELL.value,
        OrderEvent.form_extra["sale_mode"].as_string() == SaleMode.INSTALLMENT.value,
    ).order_by(OrderEvent.id.desc()).limit(1))
    if sold_on and day < sold_on:
        raise Validation(f"{label}不能早于分期售出日期", details={"field": field, "sold_on": sold_on.isoformat()})


def validate_closure_date(session: Session, item: Installment, day: date, field: str, label: str) -> None:
    """终止、结清和回收使用减免后的余额，业务日期不能早于最后一次减免。"""
    validate_sale_date(session, item, day, field, label)
    latest = session.scalar(select(func.max(AuditLog.after_json["waived_on"].as_string())).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == item.inst_no,
        AuditLog.action == AuditAction.INSTALLMENT_WAIVE.value,
    ))
    if latest and day < date.fromisoformat(latest):
        raise Validation(f"{label}不能早于最后减免日期", details={"field": field, "last_waived_on": latest})


def latest_payment_date(session: Session, installment: Installment) -> date | None:
    # 历史期次日期可能被补录覆盖，按合约核对未删除、未冲销的实际收款。
    return session.scalar(select(func.max(Cashflow.occurred_on)).where(
        valid_payment_condition(), Cashflow.order_id == installment.order_id, Cashflow.source_id == installment.inst_no,
    ))


def validate_delivery_date(session: Session, item: Installment, day: date, today: date) -> None:
    if day > today:
        raise Validation("交付日期不能晚于今天", details={"field": "delivered_on"})
    validate_sale_date(session, item, day, "delivered_on", "交付日期")
    # 全额减免、追偿确认可能没有当天的收款流水，按合约审计中的业务日期补齐。
    reopened = last_reopened_id(session, item.inst_no)
    waived, settled = session.execute(select(
        func.max(AuditLog.after_json["waived_on"].as_string()),
        func.max(case((AuditLog.id > reopened, AuditLog.after_json["paid_on"].as_string()))),
    ).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == item.inst_no,
        AuditLog.action.in_((AuditAction.INSTALLMENT_WAIVE.value, AuditAction.INSTALLMENT_EARLY_SETTLE.value)),
    )).one()
    # 整单改期同步结清动作，原始审计日期仅用于没有动作记录的旧单。
    current_settlement = session.scalar(select(func.max(BusinessOperationOperator.occurred_at)).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == item.inst_no,
        BusinessOperationOperator.operation_key.in_(("SETTLE", "CONFIRM_RECOVERY")),
    ))
    if current_settlement and (not reopened or settled):
        settled = current_settlement.date().isoformat()
    dates = [date.fromisoformat(value) for value in (waived, settled) if value]
    last_payment = latest_payment_date(session, item)
    if last_payment:
        dates.append(last_payment)
    if dates and day < max(dates):
        raise Validation("交付日期不能早于结清日期", details={"field": "delivered_on", "settled_on": max(dates).isoformat()})


def validate_final_date(session: Session, item: Installment, day: date, field: str, label: str) -> None:
    """提前结清与回收均不得早于售出、减免及有效收款。"""
    if day > now_second().date():
        raise Validation(f"{label}不能晚于今天", details={"field": field})
    validate_closure_date(session, item, day, field, label)
    latest = latest_payment_date(session, item)
    if latest and day < latest:
        raise Validation(f"{label}不能早于最后收款日期",
                         details={"field": field, "last_paid_on": latest.isoformat()})


def validate_recovery_date(session: Session, installment: Installment, occurred_on: date) -> None:
    validate_final_date(session, installment, occurred_on, "occurred_on", "回收日期")


def validate_recovery_overdue(session: Session, installment: Installment, occurred_on: date, *,
                              locked_rows: Sequence[InstallmentSchedule] | None = None) -> None:
    if locked_rows is not None:
        overdue = any(period_is_overdue(row, occurred_on) for row in locked_rows)
    else:
        overdue = session.scalar(select(InstallmentSchedule.id).where(
            InstallmentSchedule.installment_id == installment.id,
            period_is_overdue(InstallmentSchedule, occurred_on),
        ).limit(1)) is not None
    if not overdue:
        raise Validation("回收日期当日须有逾期未收期次（到期次日起可回收）", details={"field": "occurred_on"})
