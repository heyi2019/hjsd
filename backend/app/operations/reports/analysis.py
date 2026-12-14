"""经营分析按可见订单分组；在库占用和已核算收支分别统计。"""
from collections import Counter, defaultdict
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import select

from app.business.inventory.inventory import in_stock_order_ids_query, in_transit_cost_query
from app.core.money import to_money
from app.domain.foundation import OrderTypeDef
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.order_profit_recognition import recognized_profit_date_expression
from .._shared import ZERO, _apply_order_scope, _validate_date_range, cashflow_totals_by_order, profit_report_filters

Dimension = Literal["game", "channel", "customer", "efficiency", "stock", "age", "risk", "ranking", "performance"]


def _inventory(session, ids, dimension):
    amounts = {}
    for amount, order_id in session.execute(in_transit_cost_query(ids).add_columns(Cashflow.order_id)
                                             .group_by(Cashflow.order_id)):
        amounts[order_id] = amount
    groups = defaultdict(list)
    today = date.today()
    for order_id, game, entry in session.execute(ids.with_only_columns(Order.id, Account.game_type, Account.inventory_entry_at)):
        days = max(0, (today - entry.date()).days)
        bucket = next(label for end, label in [(7, "0–7 天"), (30, "8–30 天"), (60, "31–60 天"),
                                               (90, "61–90 天"), (10**9, "90 天以上")] if days <= end)
        groups[(game or "未填写") if dimension == "stock" else bucket].append((days, amounts.get(order_id, ZERO)))
    rows = [dict(key=name, name=name, count=len(values), cost=sum((v for _, v in values), ZERO),
                 days=to_money(sum(d for d, _ in values) / Decimal(len(values))),
                 overdue=sum(d > 30 for d, _ in values)) for name, values in groups.items()]
    return sorted(rows, key=lambda row: -row["cost"] if dimension == "stock" else row["days"])


def _buyer_groups(session, ids):
    buyers = defaultdict(set)
    for order_id, customer_id in session.execute(select(OrderCustomerRole.order_id, OrderCustomerRole.customer_id)
            .where(OrderCustomerRole.order_id.in_(ids), OrderCustomerRole.role.in_(["BUYER", "INSTALLMENT_CUSTOMER"]))):
        buyers[order_id].add(customer_id)
    frequency = Counter(buyer for group in buyers.values() for buyer in group if len(group) == 1)
    return {order_id: "多买家" if len(group) > 1 else "期内复购" if frequency[next(iter(group))] > 1 else "期内单次购买"
            for order_id, group in buyers.items()}


def analysis_report(session, dimension: Dimension, from_date, to_date, user):
    _validate_date_range(from_date, to_date)
    if dimension in ("stock", "age"):
        ids = in_stock_order_ids_query(session, date_from=from_date, date_to=to_date, user=user)
        return _inventory(session, ids, dimension)
    recognized = recognized_profit_date_expression()
    stmt = select(Order.id, Order.order_type, Order.trade_date, recognized.label("recognized"),
                  Order.account_snapshot["game_type"].as_string().label("game"),
                  Order.account_snapshot["channel_region"].as_string().label("channel"),
                  Account.game_type, Account.channel_region, Order.owner_id, User.display_name
                  ).select_from(Order).outerjoin(Account, Account.id == Order.account_id).outerjoin(
                      User, User.id == Order.owner_id).where(*profit_report_filters(recognized, from_date, to_date))
    orders = session.execute(_apply_order_scope(stmt, user, session)).all()
    ids = [o.id for o in orders]
    totals = cashflow_totals_by_order(session, order_ids=ids)
    buyers = _buyer_groups(session, ids) if dimension == "customer" else {}
    groups = {}
    for order in orders:
        income, cost, _ = totals.get(order.id, (ZERO, ZERO, ZERO))
        profit = income - cost
        if dimension == "risk" and profit >= ZERO:
            continue
        name = {"game": order.game or order.game_type, "channel": order.channel or order.channel_region,
                "customer": buyers.get(order.id, "未关联买家"), "ranking": order.display_name,
                "performance": order.display_name}.get(dimension, order.order_type) or "未填写"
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
        row["days"] += (order.recognized - order.trade_date).days
    zero_types = set(session.scalars(select(OrderTypeDef.code).where(OrderTypeDef.is_zero_principal))) if dimension == "efficiency" else set()
    for row in groups.values():
        row["days"] = to_money(Decimal(row["days"]) / row["count"])
        row["average"] = to_money(row["profit"] / row["count"])
        base = row["cost"] if dimension == "efficiency" else row["income"]
        row["rate"] = to_money(100 * row["profit"] / base) if base > ZERO and not (
            dimension == "efficiency" and row["name"] in zero_types) else None
    return sorted(groups.values(), key=lambda row: row["profit"], reverse=dimension != "risk")


def analysis_csv(session, dimension, rows):
    """固定维度的汇总表，只导出当前维度可见的统计项。"""
    from app.core.report_csv import report_csv
    from app.shared.game_references import game_reference_labels

    headings = {"game": "游戏", "stock": "游戏", "age": "库龄", "channel": "渠道区服", "customer": "购买频次",
                "risk": "亏损业务", "efficiency": "业务类型", "ranking": "订单负责人", "performance": "订单负责人"}
    labels = {}
    if dimension in ("game", "stock", "channel"):
        games, channels = game_reference_labels(session)
        labels["name"] = channels if dimension == "channel" else games
    if dimension in ("risk", "efficiency", "performance"):
        labels["kind" if dimension == "performance" else "name"] = dict(
            session.execute(select(OrderTypeDef.code, OrderTypeDef.name)).all())
    fields = [("name", headings[dimension])]
    if dimension == "performance":
        fields.append(("kind", "业务类型"))
    if dimension in ("age", "stock"):
        fields.extend([("count", "在库数"), ("cost", "在库占用"), ("days", "平均库龄（天）"), ("overdue", "超过 30 天")])
    else:
        fields.extend([("count", "订单数"), ("income", "收入"), ("cost", "支出"), ("profit", "订单利润"),
                       ("average", "单均利润"), ("losses", "亏损单数"),
                       ("rate", "成本回报率（%）" if dimension == "efficiency" else "利润率（%）")])
        if dimension == "efficiency":
            fields.append(("days", "平均周期（天）"))
    return report_csv({"items": rows}, columns=[(k, name, True) for k, name in fields],
                      value_labels=labels, include_row_type=False)
