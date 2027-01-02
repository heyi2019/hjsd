"""月度经营损益。

订单贡献口径：订单收入 / 成本按各订单
「所有收入 − 所有支出」取数，与订单利润明细、业务级损益、分润基数同源。
资金走向只有收入 / 支出两种：已入账返点属于收入，未收款坏账不重复计入支出。返点收益列是「其中返点」的展示项，
已含在订单收入里，不重复加进经营利润；该列仅汇总有有效收入流水的返点记录，
与利润明细同源。
经营利润与净利润分别用订单利润和订单净利润减去工作室净收支。
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import Date, and_, case, cast, or_, select
from sqlalchemy.orm import Session

from app.business.orders.querying.outbound_time import outbound_time_expression, sale_timestamp_expression
from app.core.money import to_money_or_zero
from app.core.security import CurrentUser
from app.domain.enums import AccountStatus, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.order_report_dates import OrderReportDate, report_dates_ready
from app.shared.team_scope import current_team
from app.finance.cashflow.reads.studio_reporting import studio_totals_by_date
from app.shared.orders.order_profit_recognition import pending_installment_expression, recognized_profit_date_expression
from app.shared.orders.order_sale import sale_period_candidates, with_latest_posted_sale
from app.shared.scope import visible_pool_ids

from .payroll_costs import personnel_costs
from .profit_amounts import period_profits
from .period_adjustments import independent_expenses
from .order_dates import indexed_period
from .._shared import (
    ZERO,
    cashflow_totals_by_order,
    period_order_query,
    profit_report_filters,
    scoped_order_dates,
    _month_key,
    _sum_report_field,
    _validate_date_range,
)


@dataclass(frozen=True)
class PeriodPnl:
    """单次查询的报表和内部统计，保留无流水订单的核算笔数。"""
    items: list[dict[str, Any]]
    total: dict[str, Decimal]
    recognized_counts: Counter[str]
    outbound_counts: Counter[str]
    studio_cost: Decimal
    sold_cost: Decimal


def monthly_pnl_report(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, group_by_day: bool = False, owner_ids: set[int] | None = None,
) -> dict[str, Any]:
    pnl = period_pnl(session, from_date=from_date, to_date=to_date, user=user,
                     group_by_day=group_by_day, owner_ids=owner_ids)
    return {"items": pnl.items, "total": pnl.total}


# 复用不含用户、日期和工作室参数的表达式。历史售出时刻和代挂下架沿用台账校验。
_daily_dates = {
    include_unfinished: (
        recognized_profit_date_expression(
            include_unfinished_installments=include_unfinished, sale_date=OrderEvent.occurred_on,
        ).label("sale_date"),
        cast(outbound_time_expression(sale_time=sale_timestamp_expression()), Date).label("outbound_date"),
    )
    for include_unfinished in (False, True)
}


def _period_orders(
    session: Session, *, from_date: date | None, to_date: date | None, user: CurrentUser | None,
    owner_ids: set[int] | None, include_sold_cost: bool, group_by_day: bool,
):
    stmt = select(Order.id)
    if owner_ids is not None:
        stmt = stmt.where(Order.has_any_operator(owner_ids))
    if include_sold_cost or group_by_day:
        stmt = stmt.outerjoin(Account, Account.id == Order.account_id)
    if include_sold_cost:
        # 数据中心售出成本包含未完成分期，利润仍需等待分期结束。
        stmt = stmt.add_columns(
            Order.order_no, pending_installment_expression().label("pending"), Account.status.label("account_status"), Account.cost_amount,
        )
    # 只有已售出、分期与取消单可能产生核算日或出库日。建单笔数仍单独统计全部状态。
    stmt = stmt.where(Order.status.in_((OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value,
                                        OrderStatus.CANCELLED.value)))
    if not group_by_day:
        if not include_sold_cost:
            indexed = indexed_period(session, stmt, from_date=from_date, to_date=to_date, user=user)
            if indexed is not None:
                return session.execute(indexed)
        # 先排除期间内没有售出的订单；取消单保留到核算日判断，跨期再售仍取最后有效事件。
        candidates = sale_period_candidates(stmt, from_date, to_date)
        return session.execute(period_order_query(
            session, candidates, from_date=from_date, to_date=to_date, user=user,
            include_unfinished_installments=include_sold_cost,
        ))

    # 先缩小候选订单，再从该单所有已入账售出事件选定最新一笔，避免回库再售跨期误算。
    # 历史售出时刻可被 PostgreSQL 解析为当日 24:00，保留前一天候选并在下方精确裁剪。
    start = from_date - timedelta(days=1) if from_date and from_date > date.min else from_date
    candidates = sale_period_candidates(stmt, start, to_date)
    recognized, outbound = _daily_dates[include_sold_cost]
    if not include_sold_cost and report_dates_ready(session):
        # 日报的出库时刻仍取最后有效售出事件。利润日可复用已维护的索引，
        # 取消单和权限混合的历史数据沿用当前可见记录核算。
        usable = OrderReportDate.order_id == Order.id
        if current_team(session) is not None:
            usable = and_(usable, ~OrderReportDate.mixed_scope)
        candidates = candidates.outerjoin(OrderReportDate, usable)
        recognized = case((OrderReportDate.order_id.is_not(None), OrderReportDate.profit_day),
                          else_=recognized).label("sale_date")
    dated = scoped_order_dates(session, with_latest_posted_sale(candidates).add_columns(recognized, outbound), user)
    sold_in_period = and_(*profit_report_filters(dated.c.sale_date, from_date, to_date))
    outbound_in_period = and_(*profit_report_filters(dated.c.outbound_date, from_date, to_date))
    return session.execute(select(
        dated, sold_in_period.label("sold_in_period"), outbound_in_period.label("outbound_in_period"),
    ).where(or_(sold_in_period, outbound_in_period)))


def sold_cost_details(session, from_date, to_date, user):
    """与总览共用售出日期、订单范围和账号成本，含未结清分期。"""
    _validate_date_range(from_date, to_date)
    orders = _period_orders(session, from_date=from_date, to_date=to_date, user=user,
                            owner_ids=None, include_sold_cost=True, group_by_day=False)
    rows = [dict(id=row.id, number=row.order_no, day=row.sale_date, source="售出成本",
                 amount=to_money_or_zero(row.cost_amount))
            for row in orders if row.account_status == AccountStatus.SOLD.value]
    return sorted(rows, key=lambda row: (row["day"], row["number"]), reverse=True)


def period_pnl(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, group_by_day: bool = False, owner_ids: set[int] | None = None,
    include_sold_cost: bool = False, include_rebate_breakdown: bool = True,
) -> PeriodPnl:
    """月度经营损益：订单收支按资金明细，期间费用/返点单列。"""
    _validate_date_range(from_date, to_date)
    bucket_key = (lambda value: value.isoformat()) if group_by_day else _month_key
    revenue: dict[str, Decimal] = defaultdict(lambda: ZERO)
    cost: dict[str, Decimal] = defaultdict(lambda: ZERO)

    # 按利润核算日期选单和归月；订单全部收入、支出和非现金成本与利润明细同源。
    days = {}
    order_periods: dict[int, str] = {}
    sold_cost = ZERO
    outbound_counts: Counter[str] = Counter()
    for order in _period_orders(
        session, from_date=from_date, to_date=to_date, user=user, owner_ids=owner_ids,
        include_sold_cost=include_sold_cost, group_by_day=group_by_day,
    ):
        if group_by_day:
            if order.outbound_in_period:
                outbound_counts[order.outbound_date.isoformat()] += 1
            if not order.sold_in_period:
                continue
        if include_sold_cost:
            if order.account_status == AccountStatus.SOLD.value:
                sold_cost += to_money_or_zero(order.cost_amount)
            if order.pending:
                continue
        days[order.id] = order.sale_date
        order_periods[order.id] = bucket_key(order.sale_date)
    recognized_counts = Counter(order_periods.values())
    rebates = {} if include_rebate_breakdown else None
    flows = cashflow_totals_by_order(session, order_ids=order_periods, rebate_totals=rebates)
    for order_id, (income, expense, _account_cost) in flows.items():
        month = order_periods[order_id]
        revenue[month] += income
        cost[month] += expense

    # 返点是收入其中项；单列按订单核算月份汇总，不再次计入经营利润。
    rebate_income: dict[str, Decimal] = defaultdict(lambda: ZERO)
    # 数据中心不展示返点其中项，收入仍按全部有效流水计算。
    if rebates:
        for order_id, amount in rebates.items():
            rebate_income[order_periods[order_id]] += amount

    operating: dict[str, Decimal] = defaultdict(lambda: ZERO)
    personnel = defaultdict(lambda: ZERO)
    for oid, amount in personnel_costs(session, days, flows).items():
        personnel[order_periods[oid]] += amount
    if owner_ids is None:
        for day, amount in independent_expenses(session, from_date, to_date, visible_pool_ids(user)):
            operating[bucket_key(day)] += amount

    studio_income: dict[str, Decimal] = defaultdict(lambda: ZERO)
    studio_totals = {} if owner_ids is not None else studio_totals_by_date(
        session, occurred_from=from_date, occurred_to=to_date, user=user,
    )
    studio_expense: dict[str, Decimal] = defaultdict(lambda: ZERO)
    studio_cost = ZERO
    for occurred_on, (income, expense) in studio_totals.items():
        studio_cost += expense
        month = bucket_key(occurred_on)
        studio_expense[month] += expense
        studio_income[month] += income
        operating[month] += expense

    # 已核算收支即使相抵为零也保留该期，展示项的零值沿用原报表的 ZERO 格式。
    months = set(order_periods.values()) | studio_income.keys() | studio_expense.keys()
    for bucket in (revenue, cost, operating, rebate_income, studio_income):
        for month in list(bucket):
            if bucket[month] == ZERO:
                del bucket[month]
        months.update(bucket)
    items = []
    for month in sorted(months):
        income = revenue[month]
        month_cost = cost[month]
        op = operating[month]
        rebate = rebate_income[month]
        items.append(
            {
                "month": month,
                **period_profits(income - month_cost, personnel[month], studio_income[month], studio_expense[month]),
                "recognized_income": income + studio_income[month],
                "recognized_expense": month_cost + personnel[month] + studio_expense[month],
                "sales_income": income,
                "studio_other_income": studio_income[month],
                "cost": month_cost,
                "operating_expense": op,
                # 返点收入已计入 sales_income，此处只作其中项展示，不重复加回利润。
                "rebate_income": rebate,
                "studio_expense": studio_expense[month],
            }
        )
    return PeriodPnl(
        items=items, recognized_counts=recognized_counts, outbound_counts=outbound_counts,
        studio_cost=studio_cost, sold_cost=sold_cost,
        total={
            "net_profit": _sum_report_field(items, "net_profit"),
            "recognized_income": _sum_report_field(items, "recognized_income"),
            "recognized_expense": _sum_report_field(items, "recognized_expense"),
            "order_net_profit": _sum_report_field(items, "order_net_profit"),
            "order_profit": _sum_report_field(items, "order_profit"),
            "sales_income": _sum_report_field(items, "sales_income"),
            "studio_other_income": _sum_report_field(items, "studio_other_income"),
            "cost": _sum_report_field(items, "cost"),
            "studio_expense": _sum_report_field(items, "studio_expense"),
            "studio_net": _sum_report_field(items, "studio_net"),
            "operating_expense": _sum_report_field(items, "operating_expense"),
            "rebate_income": _sum_report_field(items, "rebate_income"),
            "operating_profit": _sum_report_field(items, "operating_profit"),
        },
    )
