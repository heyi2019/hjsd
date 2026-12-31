"""数据中心汇总：售出账号、在库账号和工作室收支的统一口径。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.trade_models.order import Order
from app.finance.deposits.reads import deposit_held_query
from app.business.orders.querying.query_summaries import order_status_counts_query
from app.business.inventory.transit_cost import cost_pool_ids, in_transit_cost_query, report_stock_order_ids

from .reports.monthly_pnl import period_pnl
from ._shared import _validate_date_range


def data_center_summary(
    session: Session,
    *,
    from_date: date | None = None,
    to_date: date | None = None,
    user: CurrentUser | None = None,
) -> dict[str, Decimal | int]:
    """返回数据中心订单规模、成本、利润来源及利润合计。

    订单规模按订单交易日期统计；订单利润按售出日期或代挂本系统下架日期统计；
    售出成本只统计当前已售账号，在途成本统计当前在库账号；押金占用统计可见资金账户的在押金额；
    经营利润取期间订单利润加工作室经营净额，净利润取核算收入减核算支出。
    """
    _validate_date_range(from_date, to_date)
    # 三种范围分别聚合，避免订单、流水和押金互相连接放大金额。
    counts = order_status_counts_query(
        session, trade_date_from=from_date, trade_date_to=to_date, user=user,
    ).group_by(None).with_only_columns(
        func.count(Order.id), func.count(Order.id).filter(Order.status.in_(("ACTIVE", "INSTALLMENT"))),
        maintain_column_froms=True,
    )
    stock = report_stock_order_ids(session, date_from=from_date, date_to=to_date, user=user)
    transit = in_transit_cost_query(stock, pool_ids=cost_pool_ids(user))
    order_count, active_order_count, in_transit_cost, deposit_held = session.execute(counts.add_columns(
        transit.scalar_subquery(), deposit_held_query(user=user).scalar_subquery(),
    )).one()
    pnl = period_pnl(
        session, from_date=from_date, to_date=to_date, user=user, include_sold_cost=True,
        include_rebate_breakdown=False,
    )
    monthly_total = pnl.total
    account_sale_profit = monthly_total["order_profit"]
    studio_other_income = to_money(monthly_total["studio_other_income"])
    studio_cost = to_money(pnl.studio_cost)

    return {
        "order_count": int(order_count),
        "active_order_count": int(active_order_count),
        "sold_cost": to_money(pnl.sold_cost),
        "in_transit_cost": to_money(in_transit_cost),
        "deposit_held": to_money(deposit_held),
        "studio_cost": studio_cost,
        "operating_expense": monthly_total["operating_expense"],
        "operating_profit": monthly_total["operating_profit"],
        "account_sale_profit": to_money(account_sale_profit),
        "studio_other_income": studio_other_income,
        "profit": monthly_total["operating_profit"],
        "net_profit": monthly_total["net_profit"],
        "recognized_income": monthly_total["recognized_income"],
        "recognized_expense": monthly_total["recognized_expense"],
    }
