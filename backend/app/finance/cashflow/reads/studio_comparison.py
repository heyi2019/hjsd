"""工作室科目按配置业务期对比，收入和支出分别核算。"""
from datetime import date, timedelta

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.business_period import business_period, period_start_day
from app.finance.shared.cashflow_filters import _apply_cashflow_filters
from .studio_scope import effective_studio_category, effective_studio_values, studio_operating_scope


def studio_comparison(session: Session, *, user: CurrentUser):
    start_day = period_start_day(session)
    start, end = business_period(date.today(), start_day)
    previous_start, previous_end = business_period(start - timedelta(days=1), start_day)
    direction, amount = effective_studio_values(include_payroll=False)
    scope = _apply_cashflow_filters(
        select(Cashflow.occurred_on, effective_studio_category().label("category"),
               direction.label("direction"), amount.label("amount"))
        .outerjoin(Order, Order.id == Cashflow.order_id).where(studio_operating_scope()),
        session=session, occurred_from=previous_start, occurred_to=end, user=user,
    ).subquery()
    current = func.sum(case((scope.c.occurred_on >= start, scope.c.amount), else_=0))
    previous = func.sum(case((scope.c.occurred_on < start, scope.c.amount), else_=0))
    rows = session.execute(select(scope.c.category, scope.c.direction, current.label("current"),
                                  previous.label("previous"), (current - previous).label("change"))
                           .group_by(scope.c.category, scope.c.direction)
                           .order_by(scope.c.direction, func.abs(current - previous).desc(), scope.c.category))
    return {"current": {"from_date": start, "to_date": end},
            "previous": {"from_date": previous_start, "to_date": previous_end}, "items": rows.mappings().all()}
