"""每日经营：复用损益口径并分别统计订单日期与利润核算日期。"""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import Date, case, cast, func, select
from sqlalchemy.orm import Session

from app.business.orders.querying.filters import order_list_statement
from app.business.orders.querying.outbound_time import outbound_time_expression
from app.business.inventory._common import INVENTORY_STATUSES
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.domain.parties import Customer, CustomerLead
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import business_cashflow_filter
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.shared.scope import owner_scope_filter, team_member_ids
from .._shared import ZERO, _apply_order_scope, cashflow_totals_by_order, profit_report_filters
from .monthly_pnl import monthly_pnl_report


def _created_counts(session: Session, model: type[Customer] | type[CustomerLead], *, from_date: date | None, to_date: date | None, user: CurrentUser | None, owners: set[int] | None) -> dict[str, int]:
    day = cast(model.created_at, Date)
    stmt = select(day, func.count(model.id)).group_by(day)
    if from_date is not None:
        stmt = stmt.where(model.created_at >= datetime.combine(from_date, time.min))
    if to_date is not None:
        stmt = stmt.where(model.created_at < datetime.combine(to_date + timedelta(days=1), time.min))
    if user is not None:
        visible = owner_scope_filter(model.owner_id, user, session)
        if visible is not None:
            stmt = stmt.where(visible)
    if owners is not None:
        stmt = stmt.where(model.owner_id.in_(owners))
    return {created.isoformat(): count for created, count in session.execute(stmt) if created is not None}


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
    entry_stmt = _apply_order_scope(
        select(Order.id, Account.inventory_entry_at, Account.inventory_status).join(Account, Account.id == Order.account_id), user, session,
    )
    if from_date is not None:
        entry_stmt = entry_stmt.where(Account.inventory_entry_at >= datetime.combine(from_date, time.min))
    if to_date is not None:
        entry_stmt = entry_stmt.where(Account.inventory_entry_at < datetime.combine(to_date + timedelta(days=1), time.min))
    if owners is not None:
        entry_stmt = entry_stmt.where(Order.owner_id.in_(owners))
    inbound_counts: dict[str, int] = defaultdict(int)
    stock_days: dict[int, str] = {}
    for order_id, entered_at, inventory_status in session.execute(entry_stmt):
        day = entered_at.date().isoformat()
        inbound_counts[day] += 1
        if inventory_status in INVENTORY_STATUSES:
            stock_days[order_id] = day
    inbound_occupied = defaultdict(lambda: ZERO)
    if stock_days:
        signed = case((Cashflow.direction == "OUT", Cashflow.amount), else_=-Cashflow.amount)
        costs = session.execute(select(Cashflow.order_id, func.sum(signed)).where(
            Cashflow.order_id.in_(stock_days), business_cashflow_filter(),
        ).group_by(Cashflow.order_id))
        for order_id, amount in costs:
            inbound_occupied[stock_days[order_id]] += amount
    outbound_date = cast(outbound_time_expression(), Date)
    outbound_stmt = _apply_order_scope(
        select(outbound_date, func.count(Order.id)).outerjoin(Account, Account.id == Order.account_id)
        .where(*profit_report_filters(outbound_date, from_date, to_date)).group_by(outbound_date), user, session,
    )
    if owners is not None:
        outbound_stmt = outbound_stmt.where(Order.owner_id.in_(owners))
    outbound_counts = {day.isoformat(): count for day, count in session.execute(outbound_stmt) if day is not None}
    recognized_date = recognized_profit_date_expression()
    recognized_stmt = _apply_order_scope(
        select(Order.id, recognized_date).where(
            *profit_report_filters(recognized_date, from_date, to_date)
        ), user, session,
    )
    if owners is not None:
        recognized_stmt = recognized_stmt.where(Order.owner_id.in_(owners))
    recognition_days = {order_id: day.isoformat() for order_id, day in session.execute(recognized_stmt) if day is not None}
    recognized_counts: dict[str, int] = defaultdict(int)
    outbound_profit = defaultdict(lambda: ZERO)
    for day in recognition_days.values():
        recognized_counts[day] += 1
    for order_id, (income, expense, _cost) in cashflow_totals_by_order(session, order_ids=recognition_days).items():
        outbound_profit[recognition_days[order_id]] += income - expense
    values = {item["month"]: item for item in report["items"]}
    can_read_customers = user is None or user.has(PERM_CUSTOMER_READ)
    customers = _created_counts(session, Customer, from_date=from_date, to_date=to_date, user=user, owners=owners) if can_read_customers else {}
    leads = _created_counts(session, CustomerLead, from_date=from_date, to_date=to_date, user=user, owners=owners) if can_read_customers else {}
    items = []
    for day in sorted(set(values) | set(order_counts) | set(recognized_counts) | set(inbound_counts) | set(outbound_counts) | set(customers) | set(leads), reverse=True):
        item = values.get(day, {})
        items.append({
            "date": day, "order_count": order_counts.get(day, 0),
            "recognized_order_count": recognized_counts.get(day, 0),
            "inbound_order_count": inbound_counts.get(day, 0),
            "inbound_occupied": inbound_occupied[day],
            "outbound_order_count": outbound_counts.get(day, 0),
            "outbound_profit": outbound_profit[day],
            "new_customer_count": customers.get(day, 0) if can_read_customers else None,
            "new_lead_count": leads.get(day, 0) if can_read_customers else None,
            "recognized_income": item.get("recognized_income", ZERO),
            "recognized_expense": item.get("recognized_expense", ZERO),
            "net_profit": item.get("net_profit", ZERO),
        })
    return {"items": items}
