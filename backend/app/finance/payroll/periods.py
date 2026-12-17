"""工资周期计算：配置变更按生效日衔接，不重叠、不漏日。"""
from collections.abc import Callable
from datetime import date, timedelta
from functools import partial

from app.shared.business_period import business_period, period_for_date
from app.shared.business_period import PAYROLL_PERIOD_LOCK, period_start_day
from app.domain.payroll import PayrollPeriodPolicy
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from app.core.errors import Validation
from .calculation import PAYROLL_START_DATE


def _calendar(session: Session) -> Callable[[date], tuple[date, date]]:
    policies = list(session.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)))
    if not policies:
        return partial(business_period, start_day=period_start_day(session))
    return partial(period_for_date, initial_start_day=policies[0].start_day,
                   changes=[(item.effective_from, item.start_day) for item in policies[1:]])


def payroll_period(session: Session, day: date) -> tuple[date, date]:
    return _calendar(session)(day)


def period_bounds(session: Session, key: str) -> tuple[date, date]:
    start, end, _ = commission_period(session, key)
    return start, end


def commission_period(session: Session, key: str) -> tuple[date, date, date]:
    """在期次锁内读取一次配置，计算本期边界和最早可结转期次。"""
    session.execute(text("SELECT pg_advisory_xact_lock_shared(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    try:
        day = date.fromisoformat(key)
    except ValueError as exc:
        raise Validation("工资期次日期无效") from exc
    calendar = _calendar(session)
    start, end = calendar(day)
    if start != day:
        raise Validation("请选择有效的工资期次起始日期")
    return start, end + timedelta(days=1), calendar(PAYROLL_START_DATE)[0]


def earlier_period_starts(session: Session, start: date) -> list[date]:
    """发薪事务已持有周期配置共享锁，沿生效日变更依次展开往期。"""
    calendar = _calendar(session)
    current = calendar(PAYROLL_START_DATE)[0]
    starts = []
    while current < start:
        starts.append(current)
        current = calendar(current)[1] + timedelta(days=1)
    return starts
