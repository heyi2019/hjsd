"""按请求权限查询日期索引；取消单、跨工作室历史记录保留原核算表达式。"""
from sqlalchemy import select

from app.domain.trade_models.order import Order
from app.domain.trade_models.order_report_dates import OrderReportDate, report_dates_ready
from app.shared.orders.order_sale import sale_period_candidates
from app.shared.orders.profit_allocation import allocation_date_expression
from app.shared.team_scope import current_team
from .._shared import _apply_order_scope, period_order_query, profit_report_filters


def indexed_period(session, stmt, *, from_date, to_date, user, allocation=False, dates_ready=None):
    if dates_ready is None:
        dates_ready = report_dates_ready(session)
    if not dates_ready:
        return None
    day = OrderReportDate.allocation_day if allocation else OrderReportDate.profit_day
    scoped = _apply_order_scope(stmt, user, session)
    cached = scoped.join(OrderReportDate, OrderReportDate.order_id == Order.id).add_columns(day.label("sale_date"))
    fallback = Order.status == "CANCELLED"
    if current_team(session) is not None:
        cached = cached.where(~OrderReportDate.mixed_scope)
        mixed = select(OrderReportDate.order_id).where(OrderReportDate.mixed_scope)
        fallback = fallback | Order.id.in_(mixed)
    direct = period_order_query(session, sale_period_candidates(scoped.where(fallback), from_date, to_date),
                                from_date=from_date, to_date=to_date, user=None,
                                sale_date=allocation_date_expression() if allocation else None)
    return cached.where(*profit_report_filters(day, from_date, to_date)).union_all(direct)
