"""业务周期配置及工资期次日历，供工作台、经营报表、资金流水和发薪共用。"""
from __future__ import annotations

import calendar
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta
from functools import partial

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.options import OptionSet
from app.domain.payroll import PayrollPeriodPolicy, PayrollStatement
from app.domain.trade_models.order import Order

PERIOD_CONFIG_CODE = "BUSINESS_PERIOD"
DEFAULT_PERIOD_START_DAY = 16


def period_start_day(session: Session) -> int:
    row = session.scalar(select(OptionSet).where(OptionSet.code == PERIOD_CONFIG_CODE))
    return parse_period_start_day(row)


def parse_period_start_day(row: OptionSet | None) -> int:
    try:
        day = int(next(item["label"] for item in (row.options if row else []) if item.get("value") == "start_day"))
        return day if 1 <= day <= 31 else DEFAULT_PERIOD_START_DAY
    except (StopIteration, TypeError, ValueError, KeyError):
        return DEFAULT_PERIOD_START_DAY


def business_period(today: date, start_day: int) -> tuple[date, date]:
    def start(year: int, month: int) -> date:
        return date(year, month, min(start_day, calendar.monthrange(year, month)[1]))

    start_this_month = start(today.year, today.month)
    if today < start_this_month:
        if today.replace(day=1) == date.min:
            raise Validation("业务期次起点超出日期范围，请调整查询日期")
        previous = today.replace(day=1) - timedelta(days=1)
        return start(previous.year, previous.month), start_this_month - timedelta(days=1)
    if today.year == date.max.year and today.month == 12:
        raise Validation("下一期起点超出日期范围，请调整查询日期")
    next_month = (today.replace(day=28) + timedelta(days=4)).replace(day=1)
    return start_this_month, start(next_month.year, next_month.month) - timedelta(days=1)


def period_for_date(day: date, initial_start_day: int, changes: list[tuple[date, int]]) -> tuple[date, date]:
    start_day = initial_start_day
    effective = None
    future = None
    for when, value in sorted(changes):
        if when <= day:
            effective, start_day = when, value
        else:
            future = when
            break
    start, end = business_period(day, start_day)
    if effective and start < effective:
        start = effective
    if future and end >= future:
        end = future - timedelta(days=1)
    return start, end


PAYROLL_PERIOD_LOCK = 197806


@dataclass(frozen=True)
class PayrollCalendar:
    base: Callable[[date], tuple[date, date]]
    batches: dict[date, date]

    def __call__(self, day: date) -> tuple[date, date]:
        start, end = self.base(day)
        for first, last in self.batches.items():
            if first <= day <= last:
                return first, last
            if start <= last < day:
                start = last + timedelta(days=1)
            if day < first <= end:
                end = first - timedelta(days=1)
        return start, end


FIRST_PAYROLL_KEY = date(2026, 7, 16)


def accounting_start(session: Session, start: date) -> date:
    """保留首期旧键。已确认优先用快照，草稿从最早订单或已核算段的次日开始。"""
    if start != FIRST_PAYROLL_KEY:
        return start
    statement = PayrollStatement
    snapshot = statement.snapshot
    locked = session.execute(select(
        statement.month, snapshot["batch_start"].as_string(), snapshot["period_start"].as_string(),
        snapshot["batch_end"].as_string(),
    ).where(statement.locked_at.is_not(None), statement.month <= start).distinct()).all()
    lower = date.min
    for key, frozen, old_start, end in locked:
        if key == start:
            if frozen:
                return date.fromisoformat(frozen)
            return min(start, date.fromisoformat(old_start)) if old_start else start
        elif end:
            lower = max(lower, date.fromisoformat(end) + timedelta(days=1))
        else:
            lower = start
    earliest = session.scalar(select(func.min(Order.trade_date)))
    return min(start, max(lower, earliest or start))


def payroll_calendar(session: Session) -> PayrollCalendar:
    """按生效顺序读取一次配置，让发薪与经营报表使用相同的期次边界。"""
    policies = list(session.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)))
    base = partial(period_for_date, initial_start_day=policies[0].start_day if policies else period_start_day(session),
                   changes=[(item.effective_from, item.start_day) for item in policies[1:]])
    # 工作室核算后整批范围不可拆开。其余日期仍按原日历截取尚未覆盖的区间。
    snapshot = PayrollStatement.snapshot
    batches = {}
    for start, end in session.execute(select(
        PayrollStatement.month, func.coalesce(snapshot["batch_end"].as_string(), snapshot["period_end"].as_string()),
    ).where(PayrollStatement.locked_at.is_not(None)).distinct()):
        last = date.fromisoformat(end) if end else base(start)[1]
        batches[start] = max(batches.get(start, last), last)
    return PayrollCalendar(base, batches)


def schedule_payroll_period_change(session: Session, old_day: int, new_day: int, actor: str) -> None:
    session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": PAYROLL_PERIOD_LOCK})
    policies = list(session.scalars(select(PayrollPeriodPolicy).order_by(PayrollPeriodPolicy.effective_from)))
    if not policies:
        baseline = PayrollPeriodPolicy(effective_from=date(1, 1, 1), start_day=old_day, created_by=actor, updated_by=actor)
        session.add(baseline)
        session.flush()
        policies = [baseline]
    today = date.today()
    active = [policy for policy in policies if policy.effective_from <= today]
    changes = [(policy.effective_from, policy.start_day) for policy in active[1:]]
    _, end = period_for_date(today, active[0].start_day, changes)
    effective = end + timedelta(days=1)
    if session.scalar(select(PayrollStatement.id).where(PayrollStatement.month >= effective).limit(1)):
        raise Validation("后续工资期次已有记录，请先处理后再修改周期起始日")
    pending = next((policy for policy in policies if policy.effective_from == effective), None)
    for policy in policies:
        if policy.effective_from > today and (policy is not pending or new_day == active[-1].start_day):
            session.delete(policy)
    if new_day != active[-1].start_day and pending is not None:
        pending.start_day = new_day
        pending.updated_by = actor
    elif new_day != active[-1].start_day:
        session.add(PayrollPeriodPolicy(effective_from=effective, start_day=new_day, created_by=actor, updated_by=actor))
