"""分期逾期的实时判断，供合约、客户和工作台共用。"""
from datetime import date

from sqlalchemy import select

from app.domain.enums import InstallmentStatus
from app.domain.trade_models.installment import Installment, InstallmentSchedule


COLLECTIBLE_STATUSES = (
    InstallmentStatus.PENDING.value,
    InstallmentStatus.ACTIVE.value,
    InstallmentStatus.OVERDUE.value,
)


# 违约仍可追偿，但不能被常规逾期标记或还款中状态覆盖。
FOLLOWUP_STATUSES = (*COLLECTIBLE_STATUSES, InstallmentStatus.DEFAULTED.value)


def period_is_overdue(schedule, as_of: date):
    """适用于单个期次及同字段的 SQL 表达式，到期当天仍可正常还款。"""
    return (schedule.due_on < as_of) & (schedule.received_amount + schedule.waived_amount < schedule.due_amount)


def installment_display_status(status: str, *, is_overdue: bool) -> str:
    if status in COLLECTIBLE_STATUSES:
        return "OVERDUE" if is_overdue else "ACTIVE"
    return status


def overdue_contract_condition(as_of: date, *, include_defaulted: bool = False):
    unpaid_period = select(InstallmentSchedule.id).where(
        InstallmentSchedule.installment_id == Installment.id,
        period_is_overdue(InstallmentSchedule, as_of),
    ).exists()
    statuses = FOLLOWUP_STATUSES if include_defaulted else COLLECTIBLE_STATUSES
    return Installment.status.in_(statuses) & unpaid_period
