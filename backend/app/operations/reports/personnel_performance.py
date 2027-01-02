"""把整单业绩按有效分润的员工相对份额归属到个人。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import select

from app.business.profit_allocation.calculation import distribute_by_weight
from app.core.money import ZERO, to_money
from app.domain.enums import OrderStatus
from app.domain.users import User
from app.shared.orders.order_sale import sale_period_candidates
from app.domain.trade_models.order import Order
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.shared.orders.profit_allocation import allocation_block_reasons, allocation_date_expression
from app.domain.trade_models.order_report_dates import report_dates_ready
from .order_dates import indexed_period
from .._shared import _month_key, period_order_query
from app.shared.scope import team_member_ids
from .commission import _commission_rows_and_bases


def _missing_allocations(session, from_date, to_date, user, dates_ready):
    # 分润归期仅可能来自售出、分期和最终取消。先排除在库订单再核对未分配项。
    stmt = select(Order.id, Order.status, Order.order_no).where(
        Order.status.in_((OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value, OrderStatus.CANCELLED.value)),
        ~select(OrderProfitAllocation.id).where(OrderProfitAllocation.order_id == Order.id).exists(),
    )
    indexed = indexed_period(session, stmt, from_date=from_date, to_date=to_date, user=user, allocation=True, dates_ready=dates_ready)
    if indexed is not None:
        candidates = session.execute(indexed).all()
    else:
        stmt = sale_period_candidates(stmt, from_date, to_date)
        candidates = session.execute(period_order_query(session, stmt, from_date=from_date, to_date=to_date,
            user=user, sale_date=allocation_date_expression())).all()
    reasons = allocation_block_reasons(session, candidates)
    return [row for row in candidates if reasons[row.id] is None]


def _performance_basis(session, from_date, to_date, user, dates_ready):
    weights = {}
    basis = _commission_rows_and_bases(
        session, from_date=from_date, to_date=to_date, user=user,
        require_complete_amounts=True, performance_weights=weights, dates_ready=dates_ready,
    )
    return basis, weights


def personnel_performance(session, detail, from_date, to_date, user, *, team_id=None, coverage=None):
    dates_ready = report_dates_ready(session)
    basis, weights = _performance_basis(session, from_date, to_date, user, dates_ready)
    members = team_member_ids(session, team_id) if team_id is not None else None
    groups = defaultdict(lambda: dict(count=0, income=ZERO, profit=ZERO, losses=0, days=0))
    covered_orders = 0
    for order, staff in weights.items():
        if members is not None and not members.intersection(staff):
            continue
        covered_orders += 1
        income, cost, _ = basis.cashflows.get(order.id, (ZERO, ZERO, ZERO))
        profit = income - cost
        # 仅一人且有效权重非零时，全单归该员工，无需两次计算分币尾差。
        single = len(staff) == 1 and bool(next(iter(staff.values())))
        if not single:
            margins = distribute_by_weight(profit, staff)
            revenues = distribute_by_weight(income, staff)
        for uid in staff:
            if members is not None and uid not in members:
                continue
            row = groups[uid, order.order_type if detail else None]
            row["days"] += (basis.sale_dates[order.id] - basis.trade_dates[order.id]).days
            row["count"] += 1
            row["losses"] += int(profit < ZERO)
            row["income"] += income if single else revenues[uid]
            row["profit"] += profit if single else margins[uid]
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
        visible = {order.id for line, order in basis.rows if members is None or line.user_id in members} if (
            basis.pending or basis.unconfigured
        ) else set()
        missing = len(_missing_allocations(session, from_date, to_date, user, dates_ready)) if members is None else 0
        coverage.update(orders=covered_orders, profit=sum((row["profit"] for row in rows), ZERO),
                        pending=len(visible & basis.pending),
                        unconfigured=len(visible & basis.unconfigured) + missing)
    return sorted(rows, key=lambda row: (-row["profit"], row["key"]))

def performance_orders(session, view, from_date, to_date, user, *, team_id, user_id, order_type=None):
    dates_ready = report_dates_ready(session)
    basis, weights = _performance_basis(session, from_date, to_date, user, dates_ready)
    members = team_member_ids(session, team_id) if team_id is not None else None
    rows = []
    if view in ("pending", "unconfigured"):
        ids = basis.pending if view == "pending" else basis.unconfigured
        orders = {order for line, order in basis.rows if order.id in ids
                  and (members is None or line.user_id in members)}
        reason = "已保存的人员分配与当前可分配份额不匹配" if view == "pending" else "未匹配分润规则或未配置公司比例"
        for order in orders:
            rows.append(dict(order_id=order.id, order_no=order.order_no, day=basis.sale_dates[order.id], reason=reason))
        if view == "unconfigured" and members is None:
            for order in _missing_allocations(session, from_date, to_date, user, dates_ready):
                rows.append(dict(order_id=order.id, order_no=order.order_no, day=order.sale_date, reason="尚无分润记录"))
    else:
        for order, staff in weights.items():
            if order_type is not None and order.order_type != order_type:
                continue
            selected = {uid: rate for uid, rate in staff.items() if members is None or uid in members}
            if not selected or (user_id is not None and user_id not in selected):
                continue
            income, cost, _ = basis.cashflows.get(order.id, (ZERO, ZERO, ZERO))
            profit = income - cost
            margins = distribute_by_weight(profit, staff)
            people = [user_id] if user_id is not None else selected
            rows.append(dict(order_id=order.id, order_no=order.order_no, day=basis.sale_dates[order.id],
                             profit=profit, rate=sum(staff[uid] for uid in people), staff_rate=sum(staff.values()),
                             performance=sum(margins[uid] for uid in people)))
    return sorted(rows, key=lambda row: (row["day"], row["order_id"]), reverse=True)


def performance_months(rows):
    months = {}
    for row in rows:
        month = _month_key(row["day"])
        point = months.setdefault(month, {"month": month, "amount": ZERO, "count": 0})
        point["amount"] += row["performance"]
        point["count"] += 1
    return [months[key] for key in sorted(months)]
