"""工资周期计算：配置变更按生效日衔接，不重叠、不漏日。"""
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cached_property

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.shared.business_period import PAYROLL_PERIOD_LOCK, payroll_calendar
from .calculation import PAYROLL_START_DATE


def payroll_period(session: Session, day: date, *, previous: bool = False) -> tuple[date, date]:
    return _bounds(payroll_calendar(session), day, previous)


def _bounds(calendar: Callable[[date], tuple[date, date]], day: date, previous: bool) -> tuple[date, date]:
    start, end = calendar(day)
    if not previous:
        return start, end
    if start == date.min:
        raise Validation("上一工资期次超出日期范围，请调整查询日期")
    return calendar(start - timedelta(days=1))


@dataclass(frozen=True)
class CommissionPeriod:
    """一次事务内校验过的工资期次，end 为不含当日的上界。"""
    key: str
    start: date
    end: date
    calendar: Callable[[date], tuple[date, date]]

    @cached_property
    def earlier(self) -> list[date]:
        # 登记明细和已锁工资续发无需展开历史；首次结算与分润核算共享同一组边界。
        current = self.calendar(PAYROLL_START_DATE)[0]
        starts = []
        while current < self.start:
            starts.append(current)
            current = self.calendar(current)[1] + timedelta(days=1)
        return starts


def period_bounds(session: Session, key: str) -> tuple[date, date]:
    period = commission_period(session, key)
    return period.start, period.end


def period_day(key: str) -> date:
    try:
        return date.fromisoformat(key)
    except ValueError as exc:
        raise Validation("工资期次日期无效") from exc


def _locked_calendar(session: Session) -> Callable[[date], tuple[date, date]]:
    session.execute(text("SELECT pg_advisory_xact_lock_shared(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    return payroll_calendar(session)


def commission_period_for_day(session: Session, day: date, *, previous: bool) -> CommissionPeriod:
    """先取得期次配置共享锁，选期和工资计算共用同一份日历。"""
    calendar = _locked_calendar(session)
    start, end = _bounds(calendar, day, previous)
    if end == date.max:
        raise Validation("工资期次超出日期范围，请调整查询日期")
    return CommissionPeriod(start.isoformat(), start, end + timedelta(days=1), calendar)


def commission_period(session: Session, key: str) -> CommissionPeriod:
    day = period_day(key)
    calendar = _locked_calendar(session)
    start, end = calendar(day)
    if start != day:
        raise Validation("请选择有效的工资期次起始日期")
    return CommissionPeriod(start.isoformat(), start, end + timedelta(days=1), calendar)
