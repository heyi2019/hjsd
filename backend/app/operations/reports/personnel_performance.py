"""把整单业绩按有效分润的员工相对份额归属到个人。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import select

from app.business.profit_allocation.calculation import distribute_by_weight
from app.core.money import ZERO, to_money
from app.domain.users import User
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.shared.orders.profit_allocation import allocation_block_reasons, allocation_date_expression
from .._shared import period_order_query
from app.shared.scope import team_member_ids
from .commission import _commission_rows_and_bases


def _missing_allocations(session, from_date, to_date, user):
    stmt = select(Order.id, Order.status).where(~select(OrderProfitAllocation.id).where(
        OrderProfitAllocation.order_id == Order.id).exists())
    candidates = session.execute(period_order_query(session, stmt, from_date=from_date, to_date=to_date,
        user=user, sale_date=allocation_date_expression())).all()
    return sum(reason is None for reason in allocation_block_reasons(session, candidates).values())


def personnel_performance(session, detail, from_date, to_date, user, *, team_id=None, coverage=None):
    basis = _commission_rows_and_bases(session, from_date=from_date, to_date=to_date, user=user,
                                       require_complete_amounts=True)
    excluded = basis.pending | basis.unconfigured
    weights = defaultdict(lambda: defaultdict(Decimal))
    for line, order in basis.rows:
        if order.id in excluded or line.user_id is None or not line.allocation_rate:
            continue
        weights[order][line.user_id] += line.allocation_rate

    members = team_member_ids(session, team_id) if team_id is not None else None
    groups = defaultdict(lambda: dict(count=0, income=ZERO, profit=ZERO, losses=0, days=0))
    covered_orders = 0
    for order, staff in weights.items():
        if members is not None and not members.intersection(staff):
            continue
        covered_orders += 1
        income, cost, _ = basis.cashflows.get(order.id, (ZERO, ZERO, ZERO))
        profit = income - cost
        margins = distribute_by_weight(profit, staff)
        revenues = distribute_by_weight(income, staff)
        for uid in staff:
            if members is not None and uid not in members:
                continue
            row = groups[uid, order.order_type if detail else None]
            row["days"] += (basis.sale_dates[order.id] - basis.trade_dates[order.id]).days
            row["count"] += 1
            row["losses"] += int(profit < ZERO)
            row["income"] += revenues[uid]
            row["profit"] += margins[uid]
    users = {uid for uid, _ in groups}
    names = dict(session.execute(select(User.id, User.display_name).where(User.id.in_(users))).all()) if users else {}
    rows = []
    for (uid, kind), row in groups.items():
        income, profit = row["income"], row["profit"]
        row["days"] = to_money(Decimal(row["days"]) / row["count"])
        rows.append(dict(**row, key=f"{uid}:{kind}" if detail else str(uid), name=names.get(uid) or "未填写",
                         kind=kind, cost=income - profit, average=to_money(profit / row["count"]),
                         rate=to_money(100 * profit / income) if income > ZERO else None))
    if coverage is not None:
        visible = {order.id for line, order in basis.rows if members is None or line.user_id in members}
        missing = _missing_allocations(session, from_date, to_date, user) if members is None else 0
        coverage.update(orders=covered_orders, profit=sum((row["profit"] for row in rows), ZERO),
                        pending=len(visible & basis.pending),
                        unconfigured=len(visible & basis.unconfigured) + missing)
    return sorted(rows, key=lambda row: (-row["profit"], row["key"]))
