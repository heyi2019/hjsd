"""数据中心汇总：售出账号、在库账号和工作室收支的统一口径。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.money import to_money, to_money_or_zero
from app.core.security import CurrentUser
from app.domain.enums import AccountStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.orders.order_profit_recognition import recognized_profit_date_expression
from app.finance.cashflow.reads.studio import studio_totals_by_date
from app.finance.deposits.reads import deposit_held_total
from app.business.orders.querying.query_summaries import order_status_counts
from app.business.inventory.inventory import in_transit_cost_by_entry_date

from .reports.monthly_pnl import monthly_pnl_report
from ._shared import ZERO, _apply_order_scope, _validate_date_range, cashflow_totals_by_order, profit_report_filters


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
    工作室收支沿用资金中心的已入账手工收支口径。利润合计为订单利润
    加工作室其他收入，再减工作室成本。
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
    sale_date = recognized_profit_date_expression()
    sold_orders_stmt = _apply_order_scope(
        select(Order.id, Account.status, Account.cost_amount)
        .outerjoin(Account, Account.id == Order.account_id)
        .where(*profit_report_filters(recognized_profit_date_expression(include_unfinished_installments=True), from_date, to_date)),
        user,
        session,
    )
    sold_orders = session.execute(sold_orders_stmt).all()
    sold_order_ids = list(session.scalars(_apply_order_scope(
        select(Order.id).where(*profit_report_filters(sale_date, from_date, to_date)), user, session,
    )))
    cashflow_totals = cashflow_totals_by_order(
        session,
        order_ids=sold_order_ids,
    )
    sold_cost = sum(
        (to_money_or_zero(cost) for _, status, cost in sold_orders if status == AccountStatus.SOLD.value),
        ZERO,
    )
    account_sale_profit = sum(
        (income - expense for income, expense, _buy in cashflow_totals.values()),
        ZERO,
    )

    in_transit_cost = in_transit_cost_by_entry_date(
        session,
        date_from=from_date,
        date_to=to_date,
        user=user,
    )
    studio = studio_totals_by_date(
        session,
        occurred_from=from_date,
        occurred_to=to_date,
        user=user,
    )
    studio_other_income = to_money(sum((income for income, _expense in studio.values()), ZERO))
    studio_cost = to_money(sum((expense for _income, expense in studio.values()), ZERO))
    monthly_total = monthly_pnl_report(session, from_date=from_date, to_date=to_date, user=user)["total"]

    return {
        "order_count": order_count,
        "active_order_count": active_order_count,
        "sold_cost": to_money(sold_cost),
        "in_transit_cost": to_money(in_transit_cost),
        "deposit_held": deposit_held_total(session, user=user),
        "studio_cost": studio_cost,
        "account_sale_profit": to_money(account_sale_profit),
        "studio_other_income": studio_other_income,
        "profit": to_money(account_sale_profit + studio_other_income - studio_cost),
        "net_profit": monthly_total["net_profit"],
        "recognized_income": monthly_total["recognized_income"],
        "recognized_expense": monthly_total["recognized_expense"],
    }
