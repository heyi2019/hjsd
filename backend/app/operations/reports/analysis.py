"""经营分析按可见订单分组；在库占用和已核算收支分别统计。"""
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import func, select

from app.business.inventory.inventory import in_stock_order_ids_query, in_transit_cost_by_order_query
from app.core.money import to_money
from app.domain.foundation import OrderTypeDef
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.orders.amount_scope import complete_amount_scope
from app.shared.orders.order_filters import order_id_in
from .._shared import ZERO, _validate_date_range, cashflow_totals_by_order, period_order_query

Dimension = Literal["game", "channel", "customer", "efficiency", "stock", "age", "risk", "ranking", "performance"]


def _inventory(session, ids, dimension):
    amounts = {}
    for amount, order_id in session.execute(in_transit_cost_by_order_query().where(Cashflow.order_id.in_(ids))):
        amounts[order_id] = amount
    groups = defaultdict(list)
    today = date.today()
    for order_id, game, entry in session.execute(ids.with_only_columns(Order.id, Account.game_type, Account.inventory_entry_at)):
        days = max(0, (today - entry.date()).days)
        bucket = next(label for end, label in [(7, "0–7 天"), (30, "8–30 天"), (60, "31–60 天"),
                                               (90, "61–90 天"), (10**9, "90 天以上")] if days <= end)
        groups[(game or "未填写") if dimension == "stock" else bucket].append((days, amounts.get(order_id, ZERO)))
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
    buyers = defaultdict(set)
    for order_id, customer_id in session.execute(select(OrderCustomerRole.order_id, OrderCustomerRole.customer_id)
            .where(order_id_in(OrderCustomerRole.order_id, ids), OrderCustomerRole.role.in_(["BUYER", "INSTALLMENT_CUSTOMER"]))):
        buyers[order_id].add(customer_id)
    frequency = Counter(buyer for group in buyers.values() for buyer in group if len(group) == 1)
    return {order_id: "多买家" if len(group) > 1 else "期内复购" if frequency[next(iter(group))] > 1 else "期内单次购买"
            for order_id, group in buyers.items()}


def analysis_report(session, dimension: Dimension, from_date, to_date, user):
    _validate_date_range(from_date, to_date)
    if dimension in ("stock", "age"):
        ids = in_stock_order_ids_query(session, date_from=from_date, date_to=to_date, user=user)
        return _inventory(session, ids.where(complete_amount_scope(user)) if user is not None else ids, dimension)
    # 各维度只关联需要的资料。游戏和渠道优先使用订单快照，空值回退当前账号。
    stmt = select(Order.id, Order.order_type, Order.trade_date, Order.owner_id)
    if dimension in ("game", "channel"):
        field = "game_type" if dimension == "game" else "channel_region"
        snapshot = Order.account_snapshot[field].as_string()
        name = func.coalesce(func.nullif(snapshot, ""), getattr(Account, field))
        stmt = stmt.outerjoin(Account, Account.id == Order.account_id)
    elif dimension in ("ranking", "performance"):
        name = User.display_name
        stmt = stmt.outerjoin(User, User.id == Order.owner_id)
    else:
        name = Order.order_type
    orders = session.execute(period_order_query(
        session, stmt.add_columns(name.label("group_name")), from_date=from_date, to_date=to_date, user=user,
    )).all()
    ids = [o.id for o in orders]
    totals = cashflow_totals_by_order(session, order_ids=ids)
    buyers = _buyer_groups(session, ids) if dimension == "customer" else {}
    groups = {}
    for order in orders:
        income, cost, _ = totals.get(order.id, (ZERO, ZERO, ZERO))
        profit = income - cost
        if dimension == "risk" and profit >= ZERO:
            continue
        name = buyers.get(order.id, "未关联买家") if dimension == "customer" else order.group_name or "未填写"
        key = str(order.owner_id) if dimension in ("ranking", "performance") else name
        if dimension == "performance":
            key += ":" + order.order_type
        row = groups.setdefault(key, dict(key=key, name=name, kind=order.order_type if dimension == "performance" else None,
                                          count=0, income=ZERO, cost=ZERO, profit=ZERO, losses=0, days=0))
        row["count"] += 1
        row["income"] += income
        row["cost"] += cost
        row["profit"] += profit
        row["losses"] += int(profit < ZERO)
        row["days"] += (order.sale_date - order.trade_date).days
    zero_types = set(session.scalars(select(OrderTypeDef.code).where(OrderTypeDef.is_zero_principal))) if dimension == "efficiency" else set()
    for row in groups.values():
        row["days"] = to_money(Decimal(row["days"]) / row["count"])
        row["average"] = to_money(row["profit"] / row["count"])
        base = row["cost"] if dimension == "efficiency" else row["income"]
        row["rate"] = to_money(100 * row["profit"] / base) if base > ZERO and not (
            dimension == "efficiency" and row["name"] in zero_types) else None
    return sorted(groups.values(), key=lambda row: row["profit"], reverse=dimension != "risk")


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
    # 界面合并的负责人和业务类型在 CSV 中分列，显隐和顺序跟随同一配置。
    columns = []
    for key, caption in fields:
        if key == "name" and dimension == "performance":
            columns.extend([("name", "订单负责人", True), ("kind", "业务类型", True)])
        else:
            columns.append((key, caption + "（%）" if key == "rate" else caption, True))
    return report_csv({"items": rows}, columns=columns, value_labels=labels, include_row_type=False)
