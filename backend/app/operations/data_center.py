"""数据中心汇总：售出账号、在库账号和工作室收支的统一口径。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import AccountStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.order_sale import order_sale_date_expression
from app.finance.cashflow.reads.studio import studio_totals_by_date
from app.finance.deposits.reads import deposit_held_total
from app.business.orders.query_summaries import order_status_counts
from app.business.inventory.inventory import inventory_cost_by_entry_date

from ._shared import ZERO, _apply_order_scope, _validate_date_range, cashflow_totals_by_order


def data_center_summary(
    session: Session,
    *,
    from_date: date | None = None,
    to_date: date | None = None,
    user: CurrentUser | None = None,
) -> dict[str, Decimal | int]:
    """返回数据中心订单规模、成本、利润来源及利润合计。

    订单规模按订单交易日期统计；订单利润按售出日期统计，包含售出后的冲销；
    售出成本只统计当前已售账号，在途成本统计当前在库账号；押金占用统计可见资金账户的在押金额；
    工作室收支沿用资金中心的已入账手工收支口径。利润合计为账号售出利润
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
    sale_date = order_sale_date_expression()
    sold_orders_stmt = _apply_order_scope(
        select(Order.id, Account.status)
        .outerjoin(Account, Account.id == Order.account_id)
        .where(sale_date.is_not(None)),
        user,
        session,
    )
    if from_date is not None:
        sold_orders_stmt = sold_orders_stmt.where(sale_date >= from_date)
    if to_date is not None:
        sold_orders_stmt = sold_orders_stmt.where(sale_date <= to_date)
    sold_orders = session.execute(sold_orders_stmt).all()
    sold_order_ids = [order_id for order_id, _ in sold_orders]
    currently_sold_ids = {order_id for order_id, status in sold_orders if status == AccountStatus.SOLD.value}
    cashflow_totals = cashflow_totals_by_order(
        session,
        order_ids=sold_order_ids,
    )
    sold_cost = sum(
        (totals[2] for order_id, totals in cashflow_totals.items() if order_id in currently_sold_ids),
        ZERO,
    )
    account_sale_profit = sum(
        (income - expense for income, expense, _buy in cashflow_totals.values()),
        ZERO,
    )

    in_transit_cost = inventory_cost_by_entry_date(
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
    }
