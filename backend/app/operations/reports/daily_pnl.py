"""每日经营：复用损益口径并分别统计订单日期与利润核算日期。"""
from __future__ import annotations

from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import Date, cast, func, literal, select, union_all
from sqlalchemy.orm import Session

from app.business.orders.querying.filters import order_list_statement
from app.domain.enums import AccountStatus
from app.business.inventory.transit_cost import in_transit_cost_by_order_query
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.domain.parties import Customer, CustomerLead
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.scope import owner_scope_filter, team_member_ids
from .._shared import ZERO, _apply_order_scope
from .monthly_pnl import period_pnl


def _created_counts_query(session: Session, model: type[Customer] | type[CustomerLead], *, from_date: date | None, to_date: date | None, user: CurrentUser | None, owners: set[int] | None):
    day = cast(model.created_at, Date)
    stmt = select(day, func.count(model.id)).group_by(day)
    if from_date is not None:
        stmt = stmt.where(model.created_at >= datetime.combine(from_date, time.min))
    if to_date is not None and to_date < date.max:
        stmt = stmt.where(model.created_at < datetime.combine(to_date + timedelta(days=1), time.min))
    if user is not None:
        visible = owner_scope_filter(model.owner_id, user, session)
        if visible is not None:
            stmt = stmt.where(visible)
    if owners is not None:
        stmt = stmt.where(model.owner_id.in_(owners))
    return stmt


def daily_pnl_report(session: Session, *, from_date: date | None, to_date: date | None, user: CurrentUser | None, team_id: int | None = None) -> dict[str, Any]:
    owners = team_member_ids(session, team_id) if team_id is not None else None
    # 日报不展示返点其中项，收入仍由有效流水完整核算。
    report = period_pnl(session, from_date=from_date, to_date=to_date, user=user,
                        group_by_day=True, owner_ids=owners, include_rebate_breakdown=False)
    order_stmt = order_list_statement(
        order_type=None, status=None, trade_date_from=from_date, trade_date_to=to_date,
        pool_id=None, keyword=None, user=user, mine=False, session=session,
    ).with_only_columns(Order.trade_date, func.count(Order.id), maintain_column_froms=True).group_by(Order.trade_date)
    if owners is not None:
        order_stmt = order_stmt.where(Order.has_any_operator(owners))
    # 三类计数分别应用各自的可见范围，不拼接明细，避免客户和需求互相放大。
    can_read_customers = user is None or user.has(PERM_CUSTOMER_READ)
    counts = [order_stmt.add_columns(literal(0))]
    if can_read_customers:
        for index, model in enumerate((Customer, CustomerLead), 1):
            stmt = _created_counts_query(session, model, from_date=from_date, to_date=to_date, user=user, owners=owners)
            counts.append(stmt.add_columns(literal(index)))
    entry_stmt = _apply_order_scope(
        select(Order.id, Account.inventory_entry_at, Account.status).join(Account, Account.id == Order.account_id), user, session,
    )
    if from_date is not None:
        entry_stmt = entry_stmt.where(Account.inventory_entry_at >= datetime.combine(from_date, time.min))
    if to_date is not None and to_date < date.max:
        entry_stmt = entry_stmt.where(Account.inventory_entry_at < datetime.combine(to_date + timedelta(days=1), time.min))
    if owners is not None:
        entry_stmt = entry_stmt.where(Order.has_any_operator(owners))
    # 先按订单汇总在库成本，再按入库日汇总。无流水、已售出的入库订单也计入笔数。
    entries = entry_stmt.cte("daily_entries")
    costs = (in_transit_cost_by_order_query()
             .join(entries, Cashflow.order_id == entries.c.id)
             .where(entries.c.status == AccountStatus.WAITING.value).subquery())
    entered = cast(entries.c.inventory_entry_at, Date)
    inbound = (select(entered, func.count(entries.c.id), literal(3), func.sum(costs.c.cost))
               .select_from(entries).outerjoin(costs, costs.c.order_id == entries.c.id).group_by(entered))
    inbound_counts, inbound_occupied = {}, {}
    order_counts, customers, leads = {}, {}, {}
    # 各自按日聚合后一次返回，避免对不同业务的明细做交叉连接。
    buckets = (order_counts, customers, leads, inbound_counts)
    combined = union_all(*(stmt.add_columns(cast(None, Cashflow.amount.type)) for stmt in counts),
                         inbound)
    for day, count, index, amount in session.execute(combined):
        if day is None:
            continue
        key = day.isoformat()
        buckets[index][key] = count
        if index == 3:
            inbound_occupied[key] = amount if amount is not None else ZERO
    outbound_counts = report.outbound_counts
    recognized_counts = report.recognized_counts
    values = {item["month"]: item for item in report.items}
    items = []
    for day in sorted(set(values) | set(order_counts) | set(recognized_counts) | set(inbound_counts) | set(outbound_counts) | set(customers) | set(leads), reverse=True):
        item = values.get(day, {})
        items.append({
            "date": day, "order_count": order_counts.get(day, 0),
            "recognized_order_count": recognized_counts.get(day, 0),
            "inbound_order_count": inbound_counts.get(day, 0),
            "inbound_occupied": inbound_occupied.get(day, ZERO),
            "outbound_order_count": outbound_counts.get(day, 0),
            "studio_net": item.get("studio_net", ZERO),
            "order_net_profit": item.get("order_net_profit", ZERO),
            "outbound_profit": item.get("order_profit", ZERO),
            "new_customer_count": customers.get(day, 0) if can_read_customers else None,
            "new_lead_count": leads.get(day, 0) if can_read_customers else None,
            "recognized_income": item.get("recognized_income", ZERO),
            "recognized_expense": item.get("recognized_expense", ZERO),
            "operating_profit": item.get("operating_profit", ZERO),
            "net_profit": item.get("net_profit", ZERO),
        })
    return {"items": items}
