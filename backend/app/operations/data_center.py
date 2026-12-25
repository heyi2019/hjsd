"""数据中心汇总：售出账号、在库账号和工作室收支的统一口径。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.finance.deposits.reads import deposit_held_total
from app.business.orders.querying.query_summaries import order_status_counts
from app.business.inventory.inventory import in_transit_cost_by_entry_date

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
    status_counts = order_status_counts(
        session,
        trade_date_from=from_date,
        trade_date_to=to_date,
        user=user,
    )
    order_count = sum(status_counts.values())
    active_order_count = sum(
        status_counts.get(status, 0)
        for status in ("ACTIVE", "INSTALLMENT")
    )
    in_transit_cost = in_transit_cost_by_entry_date(
        session,
        date_from=from_date,
        date_to=to_date,
        user=user,
    )
    pnl = period_pnl(
        session, from_date=from_date, to_date=to_date, user=user, include_sold_cost=True,
    )
    monthly_total = pnl.total
    account_sale_profit = monthly_total["sales_income"] - monthly_total["cost"]
    studio_other_income = to_money(monthly_total["studio_other_income"])
    studio_cost = to_money(pnl.studio_cost)

    return {
        "order_count": order_count,
        "active_order_count": active_order_count,
        "sold_cost": to_money(pnl.sold_cost),
        "in_transit_cost": to_money(in_transit_cost),
        "deposit_held": deposit_held_total(session, user=user),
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
