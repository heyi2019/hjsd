"""台账只将当前规则下可确认的分配记录计为已分润。"""
from collections import defaultdict
from decimal import Decimal
from typing import Literal

from sqlalchemy import Select, exists, select
from sqlalchemy.orm import Session, defer

from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment
from app.shared.profit_allocation import allocation_block_reason
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.order_amounts import order_cashflow_profit_by_order
from app.shared.order_sale import order_sale_dates
from app.shared.reminder_config import read_reminder_config
from .calculation import calculate_distribution
from .rules import rules_for_orders
from .terms import company_rate_for_order

AllocationStatus = Literal["pending", "allocated"]


def confirmed_allocation_ids(
    db: Session, orders: list[Order], *, profits: dict[int, Decimal] | None = None,
    rules: dict[int, ProfitAllocationRule] | None = None,
) -> set[int]:
    if not orders:
        return set()
    by_order = defaultdict(list)
    for row in db.scalars(select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id.in_([order.id for order in orders])
    ).order_by(OrderProfitAllocation.id)):
        by_order[row.order_id].append(row)
    if not by_order:
        return set()
    if profits is None:
        profits = order_cashflow_profit_by_order(db, order_ids=by_order)
    if rules is None:
        rules = rules_for_orders(db, [order for order in orders if order.id in by_order], profits=profits)
    confirmed = set()
    for order_id, rows in by_order.items():
        profit = profits.get(order_id, Decimal(0))
        rate = company_rate_for_order(profit, rule=rules.get(order_id), allocations=rows)
        if rate is not None:
            _, _, _, needs_adjustment = calculate_distribution(rows, profit, rate)
            if not needs_adjustment:
                confirmed.add(order_id)
    return confirmed


def matching_allocation_orders(session: Session, stmt: Select, status: AllocationStatus) -> list[Order]:
    latest_contract_status = (
        select(Installment.status).where(Installment.order_id == Order.id)
        .order_by(Installment.id.desc()).limit(1).correlate(Order).scalar_subquery()
    )
    narrowed = stmt.where(Order.status.in_(("COMPLETED", "INSTALLMENT")))
    # 「已分润」筛选的订单必然有分配记录：先用 EXISTS 圈定候选集，
    # 避免全量加载所有完结订单后再逐个确认（完结订单越多收益越大）。
    if status == "allocated":
        narrowed = narrowed.where(
            exists(select(OrderProfitAllocation.id).where(OrderProfitAllocation.order_id == Order.id))
        )
    # 分润状态判定只需 id/status/profit_rule_id/order_no 窄字段；
    # defer 掉 JSONB 大字段（账号快照/表单扩展/选项快照）与备注，避免逐行搬运大字段。
    candidates = narrowed.add_columns(latest_contract_status).options(
        defer(Order.account_snapshot),
        defer(Order.form_extra),
        defer(Order.option_label_snapshot),
        defer(Order.note),
    )
    eligible = [order for order, contract in session.execute(candidates)
                if allocation_block_reason(order.status, contract) is None]
    confirmed = confirmed_allocation_ids(session, eligible)
    cutoff = read_reminder_config(session)["profit_start_date"] if status == "pending" else None
    if cutoff:
        sale_dates = order_sale_dates(session, (order.id for order in eligible))
        eligible = [order for order in eligible if order.id not in sale_dates or sale_dates[order.id] >= cutoff]
    return [order for order in eligible if (order.id in confirmed) == (status == "allocated")]
