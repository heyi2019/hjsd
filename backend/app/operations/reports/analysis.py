"""经营分析按可见订单分组；在库占用和已核算收支分别统计。"""
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import select

from app.business.inventory.transit_cost import report_stock_order_ids, in_transit_cost_by_order_query
from app.core.money import to_money
from app.domain.enums import OrderStatus
from app.domain.foundation import OrderTypeDef
from app.domain.parties import Customer, OrderCustomerRole
from app.shared.scope import owner_scope_filter
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.shared.orders.order_sale import sale_period_candidates
from app.domain.trade_models.order import Order
from .personnel_performance import personnel_performance
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.installment_customers import sale_customer_query
from .._shared import ZERO, _month_key, analysis_group_value, _validate_date_range, cashflow_totals_by_order, period_order_query

Dimension = Literal["game", "channel", "customer", "efficiency", "stock", "age", "risk", "ranking", "performance"]


StockGroup = Literal["game", "channel"]


def _inventory_orders(session, dimension, from_date, to_date, user, *, stock_group: StockGroup = "game"):
    ids = report_stock_order_ids(session, date_from=from_date, date_to=to_date, user=user)
    today = date.today()
    group_column = Account.channel_region if stock_group == "channel" else Account.game_type
    # 可见范围只筛一次。没有非押金流水的在库订单也要计入数量和库龄。
    stock = ids.with_only_columns(Order.id, Order.order_no, group_column, Account.inventory_entry_at).cte("report_stock")
    costs = in_transit_cost_by_order_query().join(stock, Cashflow.order_id == stock.c.id).subquery()
    stmt = select(stock, costs.c.cost).outerjoin(costs, costs.c.order_id == stock.c.id)
    for order_id, order_no, group, entry, amount in session.execute(stmt):
        days = max(0, (today - entry.date()).days)
        bucket = next(label for end, label in [(7, "0–7 天"), (30, "8–30 天"), (60, "31–60 天"),
                                               (90, "61–90 天"), (10**9, "90 天以上")] if days <= end)
        name = (group or "未填写") if dimension == "stock" else bucket
        yield name, dict(id=order_id, number=order_no, day=entry.date(), days=days, cost=amount if amount is not None else ZERO)


def _inventory(orders, dimension):
    groups = defaultdict(list)
    for name, row in orders:
        groups[name].append((row["days"], row["cost"]))
    # 单次遍历累加成本、库龄与逾期数，替代对同一分组的三次求和。
    rows = []
    for name, values in groups.items():
        cost = ZERO
        days = 0
        overdue = 0
        for d, v in values:
            cost += v
            days += d
            overdue += d > 30
        rows.append(dict(key=name, name=name, count=len(values), cost=cost,
                         days=to_money(Decimal(days) / Decimal(len(values))), overdue=overdue))
    return sorted(rows, key=lambda row: -row["cost"] if dimension == "stock" else row["days"])


def _buyer_groups(session, ids):
    by_role = defaultdict(lambda: defaultdict(set))
    for order_id, customer_id, role in session.execute(sale_customer_query().where(order_id_in(OrderCustomerRole.order_id, ids))):
        by_role[order_id][role].add(customer_id)
    # 成交按实际买家统计。只有旧单未留买家时才用分期客户兜底。
    buyers = {key: groups.get("BUYER") or groups["INSTALLMENT_CUSTOMER"] for key, groups in by_role.items()}
    frequency = Counter(buyer for group in buyers.values() for buyer in group if len(group) == 1)
    groups = {}
    for order_id, group in buyers.items():
        if len(group) > 1:
            groups[order_id] = None, "多买家"
        else:
            buyer_id, = group
            groups[order_id] = buyer_id, "期内复购" if frequency[buyer_id] > 1 else "期内单次购买"
    return groups


def customer_buyers(session, group, from_date, to_date, user):
    _validate_date_range(from_date, to_date)
    orders = period_order_query(session, select(Order.id), from_date=from_date, to_date=to_date, user=user)
    groups = _buyer_groups(session, session.execute(orders).scalars().all())
    counts = Counter(buyer for buyer, label in groups.values() if buyer is not None and (group == "成交买家" or label == group))
    if not counts:
        return []
    customers = select(Customer.id, Customer.customer_no, Customer.display_name).where(
        order_id_in(Customer.id, list(counts)))
    scope = owner_scope_filter(Customer.owner_id, user, session)
    if scope is not None:
        customers = customers.where(scope)
    visible = {key: (number, name) for key, number, name in session.execute(customers)}
    rows = []
    for buyer in sorted(counts, key=lambda key: (-counts[key], key)):
        number, name = visible.get(buyer, (None, None))
        rows.append(dict(customer_id=buyer if buyer in visible else None, customer_no=number, name=name, count=counts[buyer]))
    return rows


def _recognized_orders(session, dimension, from_date, to_date, user):
    # 各维度只关联需要的资料。游戏和渠道优先使用订单快照，空值回退当前账号。
    stmt = select(Order.id, Order.order_no, Order.order_type, Order.trade_date)
    if dimension in ("game", "channel"):
        field = "game_type" if dimension == "game" else "channel_region"
        name = analysis_group_value(field)
        stmt = stmt.outerjoin(Account, Account.id == Order.account_id)
    else:
        name = Order.order_type
    if dimension == "risk":
        # 未售在库订单不产生核算日。期间仍保留取消单，按最后有效事件核定归期和整单盈亏。
        stmt = stmt.where(Order.status.in_((OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value,
                                            OrderStatus.CANCELLED.value)))
    if dimension in ("customer", "risk"):
        stmt = sale_period_candidates(stmt, from_date, to_date)
    orders = session.execute(period_order_query(
        session, stmt.add_columns(name.label("group_name")), from_date=from_date, to_date=to_date, user=user,
    )).all()
    ids = [o.id for o in orders]
    totals = cashflow_totals_by_order(session, order_ids=ids)
    buyers = _buyer_groups(session, ids) if dimension == "customer" else {}
    for order in orders:
        income, cost, _ = totals.get(order.id, (ZERO, ZERO, ZERO))
        profit = income - cost
        if dimension == "risk" and profit >= ZERO:
            continue
        buyer_id, name = buyers.get(order.id, (None, "未关联买家")) if dimension == "customer" else (None, order.group_name or "未填写")
        yield name, order, income, cost, profit, buyer_id


def analysis_report(session, dimension: Dimension, from_date, to_date, user, *, team_id=None, coverage=None, loss_days=None, cycle_months=None, buyer_months=None, stock_group: StockGroup = "game"):
    _validate_date_range(from_date, to_date)
    if dimension in ("ranking", "performance"):
        return personnel_performance(session, dimension == "performance", from_date, to_date, user, team_id=team_id, coverage=coverage)
    if dimension in ("stock", "age"):
        return _inventory(_inventory_orders(session, dimension, from_date, to_date, user, stock_group=stock_group), dimension)
    groups = {}
    buyer_ids = defaultdict(set)
    for name, order, income, cost, profit, buyer_id in _recognized_orders(session, dimension, from_date, to_date, user):
        row = groups.setdefault(name, dict(key=name, name=name, kind=None,
                                          count=0, income=ZERO, cost=ZERO, profit=ZERO, losses=0, days=0))
        if dimension == "risk" and loss_days is not None:
            day = order.sale_date
            point = loss_days.setdefault(day, dict(day=day, count=0, profit=ZERO))
            point["count"] += 1
            point["profit"] += profit
        cycle_days = (order.sale_date - order.trade_date).days
        if cycle_months is not None:
            month = _month_key(order.sale_date)
            point = cycle_months.setdefault(month, dict(month=month, count=0, total_days=0))
            point["count"] += 1
            point["total_days"] += cycle_days
        if buyer_id is not None:
            buyer_ids[name].add(buyer_id)
            if buyer_months is not None:
                buyer_months.setdefault(_month_key(order.sale_date), set()).add(buyer_id)
        row["count"] += 1
        row["income"] += income
        row["cost"] += cost
        row["profit"] += profit
        row["losses"] += int(profit < ZERO)
        row["days"] += cycle_days
    zero_types = set(session.scalars(select(OrderTypeDef.code).where(OrderTypeDef.is_zero_principal))) if dimension == "efficiency" else set()
    for row in groups.values():
        row["days"] = to_money(Decimal(row["days"]) / row["count"])
        if dimension == "customer":
            row["buyer_count"] = len(buyer_ids[row["name"]]) if row["name"] in buyer_ids else None
        row["average"] = to_money(row["profit"] / row["count"])
        base = row["cost"] if dimension == "efficiency" else row["income"]
        row["rate"] = to_money(100 * row["profit"] / base) if base > ZERO and not (
            dimension == "efficiency" and row["name"] in zero_types) else None
    return sorted(groups.values(), key=lambda row: row["profit"], reverse=dimension != "risk")


def analysis_orders(session, dimension, group, from_date, to_date, user, *, overdue=False, cycle=False, customer_orders=False, customer_id=None, stock_group: StockGroup = "game"):
    _validate_date_range(from_date, to_date)
    if customer_id is not None:
        query = select(Customer.id).where(Customer.id == customer_id)
        scope = owner_scope_filter(Customer.owner_id, user, session)
        if scope is not None:
            query = query.where(scope)
        if session.scalar(query) is None:
            return []
    if dimension in ("stock", "age"):
        rows = [row for name, row in _inventory_orders(session, dimension, from_date, to_date, user, stock_group=stock_group)
                if name == group and (not overdue or row["days"] > 30)]
    elif cycle and dimension == "efficiency":
        stmt = select(Order.id, Order.order_no, Order.trade_date)
        if group:
            stmt = stmt.where(Order.order_type == group)
        period = period_order_query(session, stmt, from_date=from_date, to_date=to_date, user=user).subquery()
        days = (period.c.sale_date - period.c.trade_date).label("days")
        return session.execute(select(period.c.id, period.c.order_no.label("number"), period.c.trade_date,
                                      period.c.sale_date.label("day"), days)
                               .order_by(days.desc(), period.c.sale_date.desc(), period.c.id.desc())).mappings().all()
    else:
        rows = [dict(id=order.id, number=order.order_no, day=order.sale_date, income=income, cost=cost, profit=profit)
                for name, order, income, cost, profit, buyer_id in _recognized_orders(session, dimension, from_date, to_date, user)
                if (name == group or (dimension == "customer" and group == "成交买家" and customer_id is not None)
                    or (dimension == "risk" and not group and from_date is not None and to_date is not None))
                and (customer_id is None or buyer_id == customer_id) and (profit < ZERO or (dimension == "customer" and customer_orders))]
    return sorted(rows, key=lambda row: (row["day"], row["id"]), reverse=True)


def analysis_csv(session, dimension: Dimension, rows, *, desktop_columns: bool = False):
    """固定维度的汇总表，只导出当前维度可见的统计项。"""
    from app.core.report_csv import report_csv
    from app.shared.games.game_references import game_reference_labels

    from app.settings.lists.scopes import ANALYSIS_SCOPES
    from app.settings.lists.services.configs import get_config

    scope = ANALYSIS_SCOPES[dimension]
    if desktop_columns:
        fields = [(col["key"], col["label"]) for col in get_config(session, scope.code)["columns"] if col["is_visible"]]
    else:
        fields = [(col.key, col.label) for col in scope.columns]
    labels = {}
    if dimension in ("game", "stock", "channel"):
        games, channels = game_reference_labels(session)
        labels["name"] = channels if dimension == "channel" else games
    if dimension in ("risk", "efficiency", "performance"):
        labels["kind" if dimension == "performance" else "name"] = dict(
            session.execute(select(OrderTypeDef.code, OrderTypeDef.name)).all())
    # 界面合并的分润人员和业务类型在 CSV 中分列，显隐和顺序跟随同一配置。
    columns = []
    for key, caption in fields:
        if key == "name" and dimension == "performance":
            columns.extend([("name", "分润人员", True), ("kind", "业务类型", True)])
        else:
            columns.append((key, caption + "（%）" if key == "rate" else caption, True))
    return report_csv({"items": rows}, columns=columns, value_labels=labels, include_row_type=False)
