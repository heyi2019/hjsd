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


def period_is_overdue(schedule, as_of: date):
    """适用于单个期次及同字段的 SQL 表达式，到期当天仍可正常还款。"""
    return (schedule.due_on < as_of) & (schedule.received_amount + schedule.waived_amount < schedule.due_amount)


def installment_display_status(status: str, *, is_overdue: bool) -> str:
    if status in COLLECTIBLE_STATUSES:
        return "OVERDUE" if is_overdue else "ACTIVE"
    return status


def overdue_contract_condition(as_of: date):
    unpaid_period = select(InstallmentSchedule.id).where(
        InstallmentSchedule.installment_id == Installment.id,
        period_is_overdue(InstallmentSchedule, as_of),
    ).exists()
    return Installment.status.in_(COLLECTIBLE_STATUSES) & unpaid_period
