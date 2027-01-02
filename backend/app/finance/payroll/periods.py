"""工资周期计算：配置变更按生效日衔接，不重叠、不漏日。"""
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cached_property

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.domain.users import User
from app.shared.business_period import (
    FIRST_PAYROLL_KEY, PAYROLL_PERIOD_LOCK, PayrollCalendar, accounting_start, payroll_calendar,
)
from .calculation import PAYROLL_START_DATE


def occupied_dates(db, calendar=None):
    calendar = calendar or payroll_calendar(db)
    return [{"start": accounting_start(db, key), "end": calendar.batches[key], "key": key}
            for key in sorted(calendar.batches)]


def batch_period(db: Session, start: date, end: date, *, confirm: bool) -> "CommissionPeriod":
    if end < start or end >= date.today():
        raise Validation("核算日期只能选择昨天及以前，结束日期不能早于开始日期")
    if confirm:
        # 项目登记与工资写入均先取同一把共享锁，独占期间重新核对覆盖范围和预览版本。
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    calendar = payroll_calendar(db)
    occupied = occupied_dates(db, calendar)
    for period in occupied:
        if period["start"] <= end and start <= period["end"]:
            raise Validation(f'{period["start"]} 至 {period["end"]} 已核算，请选择未核算日期')
    # 手选日期是批次的实际边界，即使起点恰好等于首期旧键也不得扩展。
    # 连续封存段之间没有可补算的日期，遗留奖扣归入同一空档计算。
    bounds = []
    for row in occupied:
        first, last = row["start"], row["end"]
        if bounds and (first - bounds[-1][1]).days == 1:
            first = bounds.pop()[0]
        bounds.append((first, last))
    return CommissionPeriod.from_inclusive(start, end, calendar, occupied=tuple(bounds))


def payroll_period(session: Session, day: date, *, previous: bool = False) -> tuple[date, date]:
    return _bounds(session, payroll_calendar(session), day, previous)


def _bounds(session: Session, calendar: PayrollCalendar, day: date, previous: bool) -> tuple[date, date]:
    start, end = calendar(day)
    if day < FIRST_PAYROLL_KEY and start not in calendar.batches:
        first = accounting_start(session, FIRST_PAYROLL_KEY)
        if day >= first:
            start, end = calendar(FIRST_PAYROLL_KEY)
        elif end >= first:
            end = first - timedelta(days=1)
    if not previous:
        return start, end
    first_day = accounting_start(session, start)
    if first_day == date.min:
        raise Validation("上一工资月份超出日期范围，请调整查询日期")
    return _bounds(session, calendar, first_day - timedelta(days=1), False)


@dataclass(frozen=True)
class CommissionPeriod:
    """一次事务内校验过的工资月份，end 为不含当日的上界。"""
    key: str
    start: date
    end: date
    calendar: PayrollCalendar
    occupied: tuple[tuple[date, date], ...] = ()

    @classmethod
    def from_inclusive(cls, start, end, calendar, *, occupied=()):
        if end == date.max:
            raise Validation("工资月份超出日期范围，请调整查询日期")
        return cls(start.isoformat(), start, end + timedelta(days=1), calendar, occupied)

    def item_start(self, session: Session, start: date) -> date:
        """仅连续封存段中遗留的未锁奖扣顺延到首个空档，不跨过任何未选日期。"""
        if self.occupied:
            return next((first for first, last in reversed(self.occupied) if (start - last).days == 1), start)
        by_end = {last: key for key, last in self.calendar.batches.items()}
        while start > date.min and (key := by_end.get(start - timedelta(days=1))) is not None:
            start = accounting_start(session, key)
        return start

    @cached_property
    def earlier(self) -> list[date]:
        # 登记明细和已锁工资续发无需展开历史；首次结算与分润核算共享同一组边界。
        current = self.calendar(PAYROLL_START_DATE)[0]
        starts = []
        while current < self.start:
            starts.append(current)
            current = self.calendar(current)[1] + timedelta(days=1)
        return starts


def period_day(key: str) -> date:
    try:
        return date.fromisoformat(key)
    except ValueError as exc:
        raise Validation("工资月份无效") from exc


def locked_payroll_calendar(session: Session) -> PayrollCalendar:
    session.execute(text("SELECT pg_advisory_xact_lock_shared(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    return payroll_calendar(session)


def commission_period_for_day(session: Session, day: date, *, previous: bool) -> CommissionPeriod:
    """先取得期次配置共享锁，选期和工资计算共用同一份日历。"""
    calendar = locked_payroll_calendar(session)
    start, end = _bounds(session, calendar, day, previous)
    return CommissionPeriod.from_inclusive(start, end, calendar)


def commission_period(session: Session, key: str, *, display: bool = False) -> CommissionPeriod:
    day = period_day(key)
    calendar = locked_payroll_calendar(session)
    start, end = calendar(day)
    if display and day < FIRST_PAYROLL_KEY:
        start, end = _bounds(session, calendar, day, False)
    elif start != day:
        raise Validation("请选择有效的工资月份起始日期")
    return CommissionPeriod.from_inclusive(start, end, calendar)


def lock_employee_period(db: Session, user_id: int, month: str, *, allow_closed_period: bool = False) -> CommissionPeriod:
    period = commission_period(db, month)
    start = period.start
    db.execute(text("SELECT pg_advisory_xact_lock(:namespace, :key)"),
               {"namespace": 197805, "key": user_id})
    if db.get(User, user_id) is None:
        raise NotFound("员工不存在")
    if not allow_closed_period and start in period.calendar.batches:
        raise Validation("所选日期已统一核算，不能修改工资")
    return period
