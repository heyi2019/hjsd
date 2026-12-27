"""订单整单平移和逐笔更正后的分期时间约束。"""
from datetime import date, datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.shared.installments.dates import (
    validate_delivery_date, validate_recovery_date, validate_recovery_overdue,
)
from app.business.shared.installments.payments import valid_payment_condition
from app.business.shared.installments.reopen import settlement_superseded
from app.business.shared.installments.sale_dates import validate_installment_sale_dates
from app.core.errors import Validation
from app.core.time import now_second
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment, InstallmentDisposition, InstallmentSchedule
from app.domain.trade_models.order import OrderEvent


def sync_delivery_action(db: Session, event: OrderEvent, stamp: datetime | None,
                         operator_user_ids: list[int] | None, actor: str) -> None:
    """卖号交付与已交付分期是同一次操作，历史交易和买号交付独立。"""
    if (event.form_extra or {}).get("delivery_direction") == "BUY":
        return
    contract = db.scalar(select(Installment).where(
        Installment.order_id == event.order_id, Installment.status == "DELIVERED",
    ).with_for_update())
    if contract is None or db.scalar(select(OrderEvent.id).where(
        OrderEvent.order_id == event.order_id, OrderEvent.is_posted.is_(True),
        OrderEvent.event_type == "SELL", OrderEvent.id > event.id,
    ).limit(1)):
        return
    if contract.delivered_on != event.occurred_on:
        raise Validation("交付事件与分期合约日期不一致，请先核对")
    if stamp is not None:
        contract.delivered_on, contract.updated_by = stamp.date(), actor
    operation = db.scalar(select(BusinessOperationOperator).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id == contract.inst_no,
        BusinessOperationOperator.operation_key == "DELIVER",
    ).with_for_update())
    if operation:
        if stamp is not None:
            operation.occurred_at = stamp
        if operator_user_ids is not None:
            if not operator_user_ids:
                raise Validation("分期交付至少保留一名操作人")
            operation.operator_user_ids = list(operator_user_ids)
        operation.updated_by = actor


def validate_edited_installment_dates(db: Session, order_id: int) -> None:
    """同一请求可同时移动整单并更正具体流水，按最终落库值校验，失败由请求事务整体回滚。"""
    db.flush()
    contracts = db.scalars(select(Installment).where(Installment.order_id == order_id)
                           .order_by(Installment.id).with_for_update()).all()
    if not contracts:
        return
    sales = db.scalars(select(OrderEvent.occurred_on).where(
        OrderEvent.order_id == order_id, OrderEvent.is_posted.is_(True), OrderEvent.event_type == "SELL",
        OrderEvent.form_extra["sale_mode"].as_string() == "INSTALLMENT",
    ).order_by(OrderEvent.id)).all()
    today = now_second().date()
    if any(day > today for day in sales):
        raise Validation("分期售出日期不能晚于今天")
    # 同一订单可终止再售。只在分期售出与合约逐一对应时按登记顺序配对，旧单缺失事件不猜测。
    sold = {item.id: day for item, day in zip(contracts, sales)} if len(sales) == len(contracts) else {}
    if sales and contracts[-1].status != "CANCELLED":
        sold[contracts[-1].id] = sales[-1]
    terminated = validate_installment_sale_dates(db, order_id, contracts, sold)
    payments = {number: (first, last) for number, first, last in db.execute(select(
        Cashflow.source_id, func.min(Cashflow.occurred_on), func.max(Cashflow.occurred_on),
    ).where(Cashflow.order_id == order_id, valid_payment_condition()).group_by(Cashflow.source_id))}
    numbers = [c.inst_no for c in contracts]
    waivers = {number: (date.fromisoformat(first), date.fromisoformat(last)) for number, first, last in db.execute(
        select(AuditLog.entity_id, func.min(AuditLog.after_json["waived_on"].as_string()),
               func.max(AuditLog.after_json["waived_on"].as_string())).where(
            AuditLog.entity_type == "installment", AuditLog.entity_id.in_(numbers),
            AuditLog.action == "INSTALLMENT_WAIVE",
        ).group_by(AuditLog.entity_id)) if first and last}
    actions = [(number, "CANCEL", day) for number, day in terminated.items()]
    actions.extend((number, key, stamp.date()) for number, key, stamp in db.execute(select(
        BusinessOperationOperator.entity_id, BusinessOperationOperator.operation_key,
        BusinessOperationOperator.occurred_at,
    ).where(
        BusinessOperationOperator.entity_type == "installment", BusinessOperationOperator.entity_id.in_(numbers),
        BusinessOperationOperator.operation_key.in_(("SETTLE", "CONFIRM_RECOVERY")),
    )))
    for item in contracts:
        sale = sold.get(item.id)
        first, last = payments.get(item.inst_no, (None, None))
        earliest_waiver, latest_waiver = waivers.get(item.inst_no, (None, None))
        if last and last > today:
            raise Validation("收款日期不能晚于今天")
        if sale and first and first < sale:
            raise Validation("收款日期不能早于分期售出日期")
        if sale and earliest_waiver and earliest_waiver < sale:
            raise Validation("减免日期不能早于分期售出日期")
        for number, key, action_day in actions:
            if number != item.inst_no:
                continue
            if key != "CANCEL" and (item.status not in {"DELIVERED", "SETTLED"} or settlement_superseded(db, number, key)):
                continue
            label = "终止日期" if key == "CANCEL" else "结清日期"
            if action_day > today:
                raise Validation(f"{label}不能晚于今天")
            if sale and action_day < sale:
                raise Validation(f"{label}不能早于分期售出日期")
            if last and action_day < last:
                raise Validation(f"{label}不能早于最后收款日期")
            if latest_waiver and action_day < latest_waiver:
                raise Validation(f"{label}不能早于最后减免日期")
        if item.delivered_on:
            validate_delivery_date(db, item, item.delivered_on, today)
    by_id = {item.id: item for item in contracts}
    # 首付为第 0 期，延期后以非首付期次的实际还款计划为准。
    dues = dict(db.execute(select(
        InstallmentSchedule.installment_id, func.min(InstallmentSchedule.due_on),
    ).where(InstallmentSchedule.installment_id.in_(by_id), InstallmentSchedule.period_no > 0)
        .group_by(InstallmentSchedule.installment_id)).all())
    for recovery in db.scalars(select(InstallmentDisposition).where(
        InstallmentDisposition.installment_id.in_(by_id), InstallmentDisposition.action == "RECOVER",
    )):
        contract = by_id[recovery.installment_id]
        validate_recovery_date(db, contract, recovery.occurred_on)
        # 历史坏账可能只有处置日，没有回收子单或分期计划，此时只校验可追溯的首期日期。
        if recovery.related_order_id is None and contract.id not in dues:
            if contract.first_due_on is None or recovery.occurred_on <= contract.first_due_on:
                raise Validation("回收日期须晚于首期到期日期")
        else:
            validate_recovery_overdue(db, contract, recovery.occurred_on)
    for key, sale in sold.items():
        due = dues.get(key, by_id[key].first_due_on)
        if due and due < sale:
            raise Validation("首期到期日不能早于分期售出日期")
