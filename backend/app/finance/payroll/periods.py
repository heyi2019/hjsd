"""工资周期计算：配置变更按生效日衔接，不重叠、不漏日。"""
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from functools import cached_property

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.payroll import PayrollStatement
from app.domain.trade_models.order import Order
from app.shared.business_period import PAYROLL_PERIOD_LOCK, payroll_calendar
from .calculation import PAYROLL_START_DATE


def accounting_start(session: Session, start: date) -> date:
    """首期历史工资覆盖开业至首个结算日，工资单主键保留原期次。"""
    if start != date(2026, 7, 16):
        return start
    first = select(func.min(PayrollStatement.month)).scalar_subquery()
    earliest = session.scalar(select(func.min(Order.trade_date)).where(first == start))
    return min(start, earliest) if earliest else start


def occupied_dates(db, calendar=None):
    calendar = calendar or payroll_calendar(db)
    starts = db.scalars(select(PayrollStatement.month).where(
        PayrollStatement.locked_at.is_not(None)).distinct().order_by(PayrollStatement.month)).all()
    return [{"start": accounting_start(db, key) if i == 0 else key, "end": calendar(key)[1], "key": key}
            for i, key in enumerate(starts)]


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
    return CommissionPeriod.from_inclusive(start, end, calendar)


def payroll_period(session: Session, day: date, *, previous: bool = False) -> tuple[date, date]:
    return _bounds(payroll_calendar(session), day, previous)


def _bounds(calendar: Callable[[date], tuple[date, date]], day: date, previous: bool) -> tuple[date, date]:
    start, end = calendar(day)
    if not previous:
        return start, end
    if start == date.min:
        raise Validation("上一工资月份超出日期范围，请调整查询日期")
    return calendar(start - timedelta(days=1))


@dataclass(frozen=True)
class CommissionPeriod:
    """一次事务内校验过的工资月份，end 为不含当日的上界。"""
    key: str
    start: date
    end: date
    calendar: Callable[[date], tuple[date, date]]

    @classmethod
    def from_inclusive(cls, start, end, calendar):
        if end == date.max:
            raise Validation("工资月份超出日期范围，请调整查询日期")
        return cls(start.isoformat(), start, end + timedelta(days=1), calendar)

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
        raise Validation("工资月份无效") from exc


def _locked_calendar(session: Session) -> Callable[[date], tuple[date, date]]:
    session.execute(text("SELECT pg_advisory_xact_lock_shared(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    return payroll_calendar(session)


def commission_period_for_day(session: Session, day: date, *, previous: bool) -> CommissionPeriod:
    """先取得期次配置共享锁，选期和工资计算共用同一份日历。"""
    calendar = _locked_calendar(session)
    start, end = _bounds(calendar, day, previous)
    return CommissionPeriod.from_inclusive(start, end, calendar)


def commission_period(session: Session, key: str) -> CommissionPeriod:
    day = period_day(key)
    calendar = _locked_calendar(session)
    start, end = calendar(day)
    if start != day:
        raise Validation("请选择有效的工资月份起始日期")
    return CommissionPeriod.from_inclusive(start, end, calendar)
