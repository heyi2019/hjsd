"""分期收款与期次选取。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any
from app.shared.forms.payment_proof import validate_payment_proof
from app.core.input_validation import positive_amount
from app.shared.audit import record_audit
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction
from app.domain.cashflow_attributes import accounting_attribute_for_order_event
from app.business.collaboration import create_cashflow
from app.settings.field_definitions.pools import require_pool_id
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.core.time import now_second
from app.business.shared.order_detail.timestamps import business_timestamp
from app.shared.operation_operators import operator_validation_scope, resolve_operator_ids
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.settings.attachments.proofs import attach_sale_proofs
from app.domain.enums import AccountStatus, AuditAction, EventType, InstallmentStatus, OrderStatus, ScheduleStatus
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order
from app.business.shared.installments.dates import validate_sale_date
from ..write_lock import lock_installment_for_write
from app.business.installments.schedule_rules import overdue_periods, restore_when_overdue_cleared, schedule_due_key
from ..reconciliation import reconcile_installment
from app.shared.orders.installment_amounts import display_period, period_balance, period_unpaid, remaining_receivable, total_receivable


def pay(
    session: Session,
    installment_id: int,
    *,
    amount: Any,
    paid_on: date,
    period_no: int | None = None,
    actor: str,
    pool_id: int | None = None,
    note: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    validate_form_fields: bool = True,
    proof_images: list[str] | None = None,
    sale_proofs: list[str] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> tuple[Installment, InstallmentSchedule]:
    """收款：直接登记收入资金明细，不创建订单业务事件。"""
    installment, locked_rows = lock_installment_for_write(
        session, installment_id, user, expected_revision=expected_revision,
        reopen_actor=actor if validate_form_fields else None,
    )
    if paid_on > now_second().date():
        raise Validation("收款日期不能晚于今天", details={"field": "paid_on"})
    if validate_form_fields:
        validate_sale_date(session, installment, paid_on, "paid_on", "收款日期")
        validate_payment_proof(session, "INSTPAY", proof_images)
    order = payment_order(session, installment)
    money = positive_amount(amount, field="amount")
    # 剩余应收走 shared 权威口径（减坏账、CANCELLED 归零、min 0 兜底），
    # 不再手写 total_receivable - paid 的复制公式，避免口径漂移。
    remaining_total = remaining_receivable(installment)
    if money > remaining_total:
        raise Validation(
            "收款金额超过剩余应收",
            code=ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE,
            details={
                "inst_no": installment.inst_no,
                "remaining": str(remaining_total),
                "amount": str(money),
            },
        )

    if validate_form_fields:
        schedules = reconcile_installment(session, installment, locked_rows=locked_rows)
    else:
        # 售出首付随新建计划同事务生成，此时没有历史流水可核对。
        stmt = select(InstallmentSchedule).where(InstallmentSchedule.installment_id == installment.id)
        if period_no is not None and installment.status != InstallmentStatus.OVERDUE.value:
            stmt = stmt.where(InstallmentSchedule.period_no == period_no)
        schedules = list(session.scalars(stmt.execution_options(populate_existing=True)))
    schedule = _pick_schedule(schedules, period_no)
    with operator_validation_scope(session):
        operation = post_schedule_payment(
            session, installment, order, schedule, overdue=overdue_periods(schedules), money=money, paid_on=paid_on, actor=actor,
            pool_id=require_pool_id(pool_id), note=note, operator_user_ids=operator_user_ids,
            proof_images=proof_images, user=user, sale_proofs=sale_proofs,
            validate_form_fields=validate_form_fields, form_extra=form_extra,
            sale_down_payment=not validate_form_fields and schedule.period_no == 0,
        )
        session.add(operation)
        session.flush()
    return installment, schedule


def payment_order(session: Session, installment: Installment) -> Order:
    """每次收款或整单结清，在锁定合约后核对一次订单与库存状态。"""
    order = session.get(Order, installment.order_id)
    if order is None:
        raise NotFound("分期合约所属订单不存在", details={"order_id": installment.order_id})
    if installment.status in (
        InstallmentStatus.CANCELLED.value,
        InstallmentStatus.DELIVERED.value,
        InstallmentStatus.CLOSED.value,
    ):
        raise Conflict(
            f"合约 {installment.inst_no} 状态 {installment.status}，不可收款",
            code=ErrorCode.ORDER_STATUS_CONFLICT,
            details={"inst_no": installment.inst_no, "status": installment.status},
        )

    # get_installment 已依次锁定并刷新订单、合约，异常历史单不得继续派生收款。
    if order.status != OrderStatus.INSTALLMENT.value or (
        order.account_id is not None and session.scalar(
            select(Account.status).where(Account.id == order.account_id)
        ) != AccountStatus.SOLD.value
    ):
        raise Conflict("分期合约与订单或库存状态不一致，请先核对后再收款",
                       code=ErrorCode.ORDER_STATUS_CONFLICT,
                       details={"inst_no": installment.inst_no, "order_status": order.status})
    return order


def _pick_schedule(rows: list[InstallmentSchedule], period_no: int | None) -> InstallmentSchedule:
    if period_no is not None:
        for row in rows:
            if row.period_no == period_no:
                return row
        raise NotFound(f"期次 {period_no} 不存在", details={"period_no": period_no})
    # 延期后期号顺序可能和到期顺序不同。
    outstanding = (row for row in rows if period_unpaid(row))
    schedule = min(outstanding, key=schedule_due_key, default=None)
    if schedule is None:
        raise Validation("所有期次已收满", code=ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE)
    return schedule


def post_schedule_payment(
    session: Session, installment: Installment, order: Order, schedule: InstallmentSchedule, *,
    overdue: set[int], money: Decimal, paid_on: date, actor: str, pool_id: int, note: str | None,
    operator_user_ids: list[int] | None, proof_images: list[str] | None, user: CurrentUser | None,
    sale_proofs: list[str] | None = None, validate_form_fields: bool = False, sale_down_payment: bool = False,
    form_extra: Mapping[str, Any] | None = None,
) -> BusinessOperationOperator:
    """逐期入账并审计。返回新流水的操作人快照，由调用方在本事务统一写入。"""
    outstanding = to_money(period_balance(schedule))
    if money > outstanding:
        raise Validation(
            f"第 {display_period(schedule.period_no, installment.down_payment)} 期可登记金额 {outstanding}",
            code=ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE,
            details={"period_no": schedule.period_no, "outstanding": str(outstanding)},
        )

    accounting_attribute = accounting_attribute_for_order_event(
        order.order_type, EventType.SELL.value
    )
    # 自动首付沿用售出事件，即使无人也不把登记账号写入流水。独立收款和结清保留原规则。
    ids = [] if sale_down_payment and not operator_user_ids else resolve_operator_ids(
        session, actor=actor, operator_user_ids=operator_user_ids,
    )
    flow = create_cashflow(
        session,
        pool_id=pool_id,
        occurred_on=paid_on,
        direction=Direction.IN.value,
        accounting_attribute=accounting_attribute,
        category="INSTALLMENT_PAYMENT",
        amount=money,
        source_type=CashflowSourceType.INSTALLMENT.value,
        source_id=installment.inst_no,
        actor=actor,
        operator_user_ids=ids,
        order_id=order.id,
        note=note,
        form_extra_scope="INSTPAY" if validate_form_fields else None,
        form_extra=form_extra if validate_form_fields else None,
        form_extra_context={
            "period_no": display_period(schedule.period_no, installment.down_payment), "paid_on": paid_on,
        },
        proof_images=proof_images, proof_scope="INSTPAY" if validate_form_fields else "INSTSETTLE",
        user=user,
    )
    # 合约保留最近填写值；逐笔明细以本次收款流水的已校验字段为准。
    if flow.form_extra:
        installment.form_extra = {**(installment.form_extra or {}), **flow.form_extra}
    attach_sale_proofs(session, flow, sale_proofs, user)
    schedule.received_amount = to_money(schedule.received_amount) + money
    schedule.received_on = max(schedule.received_on or paid_on, paid_on)
    was_overdue = schedule.status == ScheduleStatus.OVERDUE.value
    schedule.status = (
        ScheduleStatus.PAID.value
        if not period_unpaid(schedule)
        else ScheduleStatus.OVERDUE.value if was_overdue and schedule.due_on < now_second().date()
        else ScheduleStatus.PARTIAL.value
    )
    installment.paid_amount = to_money(installment.paid_amount) + money
    installment.updated_by = actor

    if installment.status == InstallmentStatus.PENDING.value:
        installment.status = transition(
            INSTALLMENT_TRANSITIONS,
            installment.status,
            "INSTALLMENT_PAYMENT",
            entity="分期合约",
        )
    if to_money(installment.paid_amount) >= total_receivable(installment):
        if installment.status != InstallmentStatus.DEFAULTED.value:
            installment.status = transition(
                INSTALLMENT_TRANSITIONS,
                installment.status,
                "SETTLE",
                entity="分期合约",
            )
    if schedule.status == ScheduleStatus.PAID.value:
        overdue.discard(schedule.period_no)
    restore_when_overdue_cleared(installment, overdue)

    record_audit(
        session,
        action=AuditAction.INSTALLMENT_PAYMENT,
        entity_type="installment",
        entity_id=installment.inst_no,
        actor=actor,
        after={
            "operator_user_ids": ids, "occurred_on": paid_on.isoformat(),
            "order_no": order.order_no, "inst_no": installment.inst_no,
            "flow_no": flow.flow_no, "pool_id": flow.pool_id,
            "direction": flow.direction,
            "period_no": schedule.period_no,
            "amount": str(money),
            "paid_total": str(to_money(installment.paid_amount)),
            "status": installment.status,
        },
    )
    # 新流水编号唯一，PAY 操作不会覆盖历史快照。
    return BusinessOperationOperator(
        entity_type="installment", entity_id=installment.inst_no,
        operation_key=f"PAY:{schedule.period_no}:{flow.flow_no}",
        operator_user_ids=ids, created_by=actor, updated_by=actor,
        occurred_at=business_timestamp(paid_on, flow.created_at),
    )
