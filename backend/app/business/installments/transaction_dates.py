"""分期售出、实收和结清的业务日期，供收款、终止及交付共用。"""
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session, aliased

from app.core.errors import Validation
from app.domain.enums import AuditAction, EventType, SaleMode
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent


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
    reversal = aliased(Cashflow)
    reversed_flow = select(reversal.id).where(
        reversal.source_type == "REVERSAL", reversal.source_id == Cashflow.flow_no,
        reversal.deleted_at.is_(None),
    ).exists()
    return session.scalar(select(func.max(Cashflow.occurred_on)).where(
        Cashflow.order_id == installment.order_id,
        Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == installment.inst_no,
        Cashflow.category == "INSTALLMENT_PAYMENT", Cashflow.direction == "IN",
        Cashflow.deleted_at.is_(None), ~reversed_flow,
    ))


def validate_delivery_date(session: Session, item: Installment, day: date, today: date) -> None:
    if day > today:
        raise Validation("交付日期不能晚于今天", details={"field": "delivered_on"})
    validate_sale_date(session, item, day, "delivered_on", "交付日期")
    # 全额减免、追偿确认可能没有当天的收款流水，按合约审计中的业务日期补齐。
    waived, settled = session.execute(select(
        func.max(AuditLog.after_json["waived_on"].as_string()),
        func.max(AuditLog.after_json["paid_on"].as_string()),
    ).where(
        AuditLog.entity_type == "installment", AuditLog.entity_id == item.inst_no,
        AuditLog.action.in_((AuditAction.INSTALLMENT_WAIVE.value, AuditAction.INSTALLMENT_EARLY_SETTLE.value)),
    )).one()
    dates = [date.fromisoformat(value) for value in (waived, settled) if value]
    last_payment = latest_payment_date(session, item)
    if last_payment:
        dates.append(last_payment)
    if dates and day < max(dates):
        raise Validation("交付日期不能早于结清日期", details={"field": "delivered_on", "settled_on": max(dates).isoformat()})
