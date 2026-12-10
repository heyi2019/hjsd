"""每日经营：复用损益口径并分别统计订单日期与利润核算日期。"""
from __future__ import annotations

from datetime import date
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.orders.querying.filters import order_list_statement
from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.shared.order_profit_recognition import recognized_profit_date_expression
from app.shared.scope import team_member_ids
from .._shared import ZERO, _apply_order_scope, profit_report_filters
from .monthly_pnl import monthly_pnl_report


def daily_pnl_report(session: Session, *, from_date: date | None, to_date: date | None, user: CurrentUser | None, team_id: int | None = None) -> dict[str, Any]:
    owners = team_member_ids(session, team_id) if team_id is not None else None
    report = monthly_pnl_report(session, from_date=from_date, to_date=to_date, user=user, group_by_day=True, owner_ids=owners)
    order_stmt = order_list_statement(
        order_type=None, status=None, trade_date_from=from_date, trade_date_to=to_date,
        owner_id=None, pool_id=None, keyword=None, user=user, mine=False, session=session,
    ).with_only_columns(Order.trade_date, func.count(Order.id), maintain_column_froms=True).group_by(Order.trade_date)
    if owners is not None:
        order_stmt = order_stmt.where(Order.owner_id.in_(owners))
    order_counts = {day.isoformat(): count for day, count in session.execute(order_stmt) if day is not None}
    recognized_date = recognized_profit_date_expression()
    recognized_stmt = _apply_order_scope(
        select(recognized_date, func.count(Order.id)).where(
            *profit_report_filters(recognized_date, from_date, to_date)
        ).group_by(recognized_date), user, session,
    )
    if owners is not None:
        recognized_stmt = recognized_stmt.where(Order.owner_id.in_(owners))
    recognized_counts = {day.isoformat(): count for day, count in session.execute(recognized_stmt) if day is not None}
    values = {item["month"]: item for item in report["items"]}
    items = []
    for day in sorted(set(values) | set(order_counts) | set(recognized_counts), reverse=True):
        item = values.get(day, {})
        items.append({
            "date": day, "order_count": order_counts.get(day, 0),
            "recognized_order_count": recognized_counts.get(day, 0),
            "recognized_income": item.get("recognized_income", ZERO),
            "recognized_expense": item.get("recognized_expense", ZERO),
            "net_profit": item.get("net_profit", ZERO),
        })
    return {"items": items}
