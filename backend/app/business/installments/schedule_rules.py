"""期次状态、调整条件及逾期恢复规则。"""
from __future__ import annotations
from datetime import date
from operator import attrgetter
from typing import Literal
from app.shared.orders.installment_overdue import period_is_overdue
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.state_machine import INSTALLMENT_TRANSITIONS, transition
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.enums import InstallmentStatus, ScheduleStatus


SCHEDULE_CLOSED_STATUSES = frozenset({
    InstallmentStatus.CANCELLED.value,
    InstallmentStatus.CLOSED.value,
    InstallmentStatus.DELIVERED.value,
    InstallmentStatus.SETTLED.value,
})
COMPLETED_SCHEDULE_STATUSES = frozenset({ScheduleStatus.PAID.value, ScheduleStatus.WAIVED.value})


# 延期后按到期日优先，同日按期号。
schedule_due_key = attrgetter("due_on", "period_no")


def adjustable_schedule(
    rows: list[InstallmentSchedule], period_no: int, action: Literal["延期", "减免"],
) -> InstallmentSchedule:
    """只允许调整锁定计划中未收款且未完成的期次。"""
    schedule = next((row for row in rows if row.period_no == period_no), None)
    if schedule is None:
        raise NotFound(f"期次 {period_no} 不存在", details={"period_no": period_no})
    if to_money(schedule.received_amount) > 0:
        raise Validation(f"已收期不可{action}", details={"period_no": period_no})
    if schedule.status in COMPLETED_SCHEDULE_STATUSES:
        raise Validation(f"已完成期次不可{action}", details={"period_no": period_no})
    return schedule


def overdue_periods(rows: list[InstallmentSchedule]) -> set[int]:
    today = date.today()
    return {row.period_no for row in rows if period_is_overdue(row, today)}


def restore_when_overdue_cleared(installment: Installment, overdue: set[int]) -> None:
    """仅消除旧逾期标记，不改变违约或已结清状态。"""
    if installment.status == InstallmentStatus.OVERDUE.value and not overdue:
        action = "RESUME_PAID" if to_money(installment.paid_amount) > 0 else "RESUME_UNPAID"
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, action, entity="分期合约")


def prepare_overdue_action(installment: Installment, rows: list[InstallmentSchedule]) -> None:
    overdue = overdue_periods(rows)
    restore_when_overdue_cleared(installment, overdue)
    if overdue and installment.status in {InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value}:
        installment.status = transition(INSTALLMENT_TRANSITIONS, installment.status, "DETECT_OVERDUE", entity="分期合约")
