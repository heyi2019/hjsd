"""operations.reports.profit：订单利润明细（RPT-01）。

利润口径（2026-11-05 用户裁决）：**该订单所有收入 − 所有支出**，
可正可负可 0；分页和全量明细均复用共享订单收支与非现金核算。
资金走向只有收入 / 支出两种，不以「是否生成资金流水」为界：
收入 = 资金流水 IN + 原订单回收估值；支出 = 资金流水 OUT + 分期回收的非现金库存成本。
收入大类 = 售出价 + 返点 + 其他收入子类型；支出大类 = 所有支出子类型。
返点列是「其中返点收入」展示项、已含在收入大类，不重复计入净利。
误登记撤销的返点不计入返点其中项；真实退回仍走 OUT 支出流水。
"""

from __future__ import annotations

from datetime import date
from typing import Any
from app.core.security import CurrentUser
from app.shared.scope import team_member_ids
from app.shared.orders.order_extra_values import merged_order_extra_values
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order

from .payroll_costs import personnel_costs
from .profit_amounts import order_net_profit
from .rebate_totals import active_rebate_totals_by_order
from app.shared.report_snapshot import has_report_snapshot
from .order_dates import indexed_period
from .._shared import (
    ZERO,
    _apply_order_scope,
    _month_key,
    analysis_group_value,
    _validate_date_range,
    cashflow_totals_by_order,
    period_order_query,
    period_profit_groups,
)

def _order_period(session, *, from_date, to_date, user, team_id, order_type, game, channel, keyword):
    stmt = select(Order.id, Order.order_type)
    if keyword and keyword.strip():
        stmt = stmt.where(Order.order_no.icontains(keyword.strip(), autoescape=True))
    if game is not None or channel is not None:
        stmt = stmt.outerjoin(Account, Account.id == Order.account_id)
        if game is not None:
            stmt = stmt.where(analysis_group_value("game_type") == game)
        if channel is not None:
            stmt = stmt.where(analysis_group_value("channel_region") == channel)
    if order_type:
        stmt = stmt.where(Order.order_type == order_type)
    if team_id is not None:
        stmt = stmt.where(Order.has_any_operator(team_member_ids(session, team_id)))
    indexed = indexed_period(session, stmt, from_date=from_date, to_date=to_date, user=user)
    if indexed is not None:
        return indexed
    return period_order_query(session, stmt, from_date=from_date, to_date=to_date, user=user)


def order_profit_detail(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, limit: int | None = None, offset: int = 0,
    sort_desc: bool = True, team_id: int | None = None, order_type: str | None = None, game: str | None = None, channel: str | None = None, keyword: str | None = None,
) -> dict[str, Any]:
    """订单利润按核算日期筛选，金额包含该订单所有日期的收支。"""
    _validate_date_range(from_date, to_date)
    period = _order_period(
        session, from_date=from_date, to_date=to_date, user=user, team_id=team_id, order_type=order_type, game=game, channel=channel, keyword=keyword,
    )
    rebate_by_order = {}
    income_total = cost_total = ZERO
    months = {}
    dated = (game is not None or channel is not None) and not keyword
    if limit is None:
        orders = session.execute(_ordered_profit_details(period, sort_desc)).all()
        order_ids = [row.id for row in orders]
        # 未指定上限时也支持跳过明细，汇总和趋势仍覆盖整个筛选区间。
        dated_orders = ((row, row.sale_date) for row in orders[offset:])
        count = len(order_ids)
        cashflow_by_order = cashflow_totals_by_order(session, order_ids=order_ids, rebate_totals=rebate_by_order)
        if dated:
            for row in orders:
                month = _month_key(row.sale_date)
                point = months.setdefault(month, {"month": month, "count": 0, "amount": ZERO})
                income, expense, _ = cashflow_by_order.get(row.id, (ZERO, ZERO, ZERO))
                point["count"] += 1
                point["amount"] += income - expense
        for income, expense, _ in cashflow_by_order.values():
            income_total += income
            cost_total += expense
    else:
        count = 0
        page_dates = {}
        cashflow_by_order = {}
        for group, income, expense in period_profit_groups(
            session, period, limit=limit, offset=offset, sort_desc=sort_desc, dated=dated, rebate_totals=rebate_by_order,
        ):
            if dated:
                month = _month_key(group.recognized_on)
                point = months.setdefault(month, {"month": month, "amount": ZERO, "count": 0})
                point["count"] += group.quantity
                point["amount"] += income - expense
            count += group.quantity
            income_total += income
            cost_total += expense
            if group.sale_date is not None:
                page_dates[group.detail_id] = group.sale_date
                cashflow_by_order[group.detail_id] = income, expense, ZERO
        by_id = {}
        if page_dates:
            page_stmt = _profit_details().where(Order.id.in_(page_dates))
            # 同一快照中的本页编号已经按订单和资金账户权限筛选。
            if not has_report_snapshot(session):
                page_stmt = _apply_order_scope(page_stmt, user, session)
            by_id = {row.id: row for row in session.execute(page_stmt)}
        dated_orders = ((by_id[key], sold_on) for key, sold_on in page_dates.items() if key in by_id)
    # 返点收益列 = 该订单返点记录金额合计，与收入列里的返点部分是同一笔钱。
    items = _profit_items(session, dated_orders, cashflow_by_order, rebate_by_order)
    return {
        "items": items,
        "months": [months[key] for key in sorted(months)],
        "count": count,
        "total": {
            "income": income_total,
            "cost": cost_total,
            "rebate": sum(rebate_by_order.values(), ZERO),
            "net_profit": income_total - cost_total,
        },
    }


def _profit_details():
    return select(
        Order.id, Order.order_no, Order.order_type, Order.trade_date, Order.status,
        Order.form_extra.label("order_extra"), Order.option_label_snapshot, Order.account_id,
        Order.account_snapshot["extra_values"].label("snapshot_extra"),
        Account.form_extra.label("account_extra"),
    ).outerjoin(Account, Account.id == Order.account_id)


def _ordered_profit_details(period, sort_desc):
    period = period.subquery()
    stmt = _profit_details().join(period, period.c.id == Order.id).add_columns(period.c.sale_date)
    keys = (period.c.sale_date, period.c.id)
    return stmt.order_by(*(key.asc() if sort_desc is False else key.desc() for key in keys))


def _profit_items(session, dated_orders, cashflow_by_order, rebate_by_order):
    dated_orders = list(dated_orders)
    personnel = personnel_costs(session, {order.id: day for order, day in dated_orders}, cashflow_by_order)
    no_totals = (ZERO, ZERO, ZERO)
    items = []
    for order, sale_date in dated_orders:
        extra_values, snapshots = merged_order_extra_values(
            order.order_extra, order.account_extra, order.snapshot_extra, order.option_label_snapshot,
            has_account=order.account_id is not None,
        )
        income, expense, _account_cost = cashflow_by_order.get(order.id, no_totals)
        rebate = rebate_by_order.get(order.id, ZERO)
        items.append(
            {
                "order_no": order.order_no,
                "order_id": order.id,
                "order_type": order.order_type,
                "trade_date": order.trade_date.isoformat(),
                "sale_date": sale_date.isoformat(),
                "status": order.status,
                "income": income,
                "cost": expense,
                # 返点收入已计入上面的 income，此处只作其中项展示，不重复加进净利。
                "rebate": rebate,
                "net_profit": income - expense,
                "personnel_cost": personnel.get(order.id, ZERO),
                "order_net_profit": order_net_profit(income - expense, personnel.get(order.id, ZERO)),
                "extra_values": extra_values,
                "option_label_snapshot": snapshots,
            }
        )
    return items


def profit_export_batches(session: Session, *, from_date, to_date, user, sort_desc, team_id=None, order_type=None, game=None, channel=None, keyword=None, batch_size=500):
    """同一游标按导出顺序读取明细，金额及扩展列只在当前批保留。"""
    _validate_date_range(from_date, to_date)
    period = _order_period(
        session, from_date=from_date, to_date=to_date, user=user, team_id=team_id, order_type=order_type, game=game, channel=channel, keyword=keyword,
    )
    stmt = _ordered_profit_details(period, sort_desc)
    with session.execute(stmt.execution_options(yield_per=batch_size)) as result:
        for orders in result.partitions(batch_size):
            ids = [order.id for order in orders]
            yield _profit_items(
                session,
                ((order, order.sale_date) for order in orders),
                cashflow_totals_by_order(session, order_ids=ids),
                active_rebate_totals_by_order(session, ids),
            )
