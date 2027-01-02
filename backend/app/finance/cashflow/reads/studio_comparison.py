"""工作室科目按配置业务期对比，收入和支出分别核算。"""
from datetime import date, timedelta

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.shared.business_period import business_period, period_start_day

from .studio_rollup import studio_rows
from .studio_scope import studio_operating_scope


def studio_comparison(session: Session, *, user: CurrentUser):
    start_day = period_start_day(session)
    start, end = business_period(date.today(), start_day)
    previous_start, previous_end = business_period(start - timedelta(days=1), start_day)
    scope = studio_rows(session, user=user, conditions=[studio_operating_scope()],
                        occurred_from=previous_start, occurred_to=end).c
    current = func.sum(case((scope.occurred_on >= start, scope.amount), else_=0))
    previous = func.sum(case((scope.occurred_on < start, scope.amount), else_=0))
    rows = session.execute(select(scope.category, scope.direction, current.label("current"),
                                  previous.label("previous"), (current - previous).label("change"))
                           .group_by(scope.category, scope.direction)
                           .order_by(scope.direction, func.abs(current - previous).desc(), scope.category))
    return {"current": {"from_date": start, "to_date": end},
            "previous": {"from_date": previous_start, "to_date": previous_end}, "items": rows.mappings().all()}
