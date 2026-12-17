"""operations.reports.profit：订单利润明细（RPT-01）。

利润口径（2026-11-05 用户裁决）：**该订单所有收入 − 所有支出**，
可正可负可 0；与分润基数同源，取数统一走 `cashflow_totals_by_order`。
资金走向只有收入 / 支出两种，不以「是否生成资金流水」为界：
收入 = 资金流水 IN + 未入流水的返点 + 原订单回收估值；支出 = 资金流水 OUT + 分期回收的非现金库存成本。
收入大类 = 售出价 + 返点 + 其他收入子类型；支出大类 = 所有支出子类型。
返点列是「其中返点收入」展示项、已含在收入大类，不重复计入净利。
误登记撤销的返点不计入返点其中项；真实退回仍走 OUT 支出流水。
"""

from __future__ import annotations

from datetime import date
from typing import Any
from app.core.security import CurrentUser
from app.shared.orders.order_extra_values import merged_order_extra_values
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order

from .rebate_totals import active_rebate_totals_by_order
from .._shared import (
    ZERO,
    _apply_order_scope,
    _validate_date_range,
    cashflow_totals_by_order,
    period_order_query,
)

def order_profit_detail(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, limit: int | None = None, offset: int = 0,
    sort_desc: bool = True,
) -> dict[str, Any]:
    """订单利润按核算日期筛选，金额包含该订单所有日期的收支。"""
    _validate_date_range(from_date, to_date)
    period = period_order_query(
        session, select(Order.id), from_date=from_date, to_date=to_date, user=user,
    ).subquery()
    details = select(
        Order.id, Order.order_no, Order.order_type, Order.trade_date, Order.status,
        Order.form_extra.label("order_extra"), Order.option_label_snapshot, Order.account_id,
        Order.account_snapshot["extra_values"].label("snapshot_extra"),
        Account.form_extra.label("account_extra"),
    ).outerjoin(Account, Account.id == Order.account_id)
    if limit is None:
        orders = session.execute(details.join(period, period.c.id == Order.id).add_columns(period.c.sale_date)).all()
        order_ids = [row.id for row in orders]
        dated_orders = ((row, row.sale_date) for row in orders)
    else:
        # 全期编号用于合计，只有当前页需要保留核算日期、回查扩展字段。
        sort_keys = (period.c.sale_date, period.c.id)
        if sort_desc:
            sort_keys = tuple(key.desc() for key in sort_keys)
        order_ids = []
        page_dates = {}
        for position, (order_id, sold_on) in enumerate(session.execute(select(period).order_by(*sort_keys))):
            order_ids.append(order_id)
            if offset <= position < offset + limit:
                page_dates[order_id] = sold_on
        by_id = {}
        if page_dates:
            page_stmt = _apply_order_scope(details.where(Order.id.in_(page_dates)), user, session)
            by_id = {row.id: row for row in session.execute(page_stmt)}
        dated_orders = ((by_id[key], sold_on) for key, sold_on in page_dates.items() if key in by_id)
    cashflow_by_order = cashflow_totals_by_order(session, order_ids=order_ids)
    # 返点收益列 = 该订单返点记录金额合计，与收入列里的返点部分是同一笔钱。
    rebate_by_order = active_rebate_totals_by_order(session, order_ids)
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
                "extra_values": extra_values,
                "option_label_snapshot": snapshots,
            }
        )
    income_total = cost_total = ZERO
    for income, expense, _ in cashflow_by_order.values():
        income_total += income
        cost_total += expense
    return {
        "items": items,
        "count": len(order_ids),
        "total": {
            "income": income_total,
            "cost": cost_total,
            "rebate": sum(rebate_by_order.values(), ZERO),
            "net_profit": income_total - cost_total,
        },
    }
