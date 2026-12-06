"""工资周期计算：配置变更按生效日衔接，不重叠、不漏日。"""
from datetime import date, timedelta

from app.shared.business_period import business_period, period_for_date
from app.shared.business_period import PAYROLL_PERIOD_LOCK, period_start_day
from app.domain.payroll import PayrollPeriodPolicy
from sqlalchemy import select, text
from sqlalchemy.orm import Session
from app.core.errors import Validation


def payroll_period(session: Session, day: date) -> tuple[date, date]:
    policies = list(session.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)))
    if not policies:
        return business_period(day, period_start_day(session))
    return period_for_date(day, policies[0].start_day,
                           [(item.effective_from, item.start_day) for item in policies[1:]])


def period_bounds(session: Session, key: str) -> tuple[date, date]:
    session.execute(text("SELECT pg_advisory_xact_lock_shared(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    try:
        day = date.fromisoformat(key)
    except ValueError as exc:
        raise Validation("工资期次日期无效") from exc
    start, end = payroll_period(session, day)
    if start != day:
        raise Validation("请选择有效的工资期次起始日期")
    return start, end + timedelta(days=1)
