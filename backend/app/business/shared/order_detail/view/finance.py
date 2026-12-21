"""订单详情财务汇总计算。"""
from __future__ import annotations

from decimal import Decimal

from sqlalchemy.orm import Session

from app.shared.orders.order_noncash import NoncashTotals, noncash_totals_by_order

from .execution_schemas import (
    ExecutionCashflowOut,
    ExecutionFinanceSummaryOut,
    ExecutionRebateOut,
)


def build_finance_summary(
    db: Session,
    *,
    order_ids: list[int],
    event_cashflows: dict[str, ExecutionCashflowOut],
    order_cashflows: dict[int, list[ExecutionCashflowOut]],
    order_rebates: dict[int, list[ExecutionRebateOut]],
    deposit_loss_flow_nos: set[str],
    noncash_by_order: dict[int, NoncashTotals] | None = None,
) -> ExecutionFinanceSummaryOut:
    """按详情明细计算收入、支出与净额。

    收支与净额按整单计算，返点其中项只统计调用方可见的返点。
    押金损失流水不重复计入支出；非现金回收成本从订单利润口径取数；坏账不重复扣减。
    """
    zero = Decimal("0.00")
    cashflow_income = zero
    total_expense = zero
    for flow in [*event_cashflows.values(), *[item for flows in order_cashflows.values() for item in flows]]:
        if flow.flow_no in deposit_loss_flow_nos:
            continue
        if flow.direction == "IN":
            cashflow_income += flow.amount
        else:
            total_expense += flow.amount

    rebate_income = sum(
        (
            rebate.amount
            for rebates in order_rebates.values()
            for rebate in rebates
        ),
        zero,
    )
    if noncash_by_order is None:
        noncash_by_order = noncash_totals_by_order(db, order_ids=order_ids)
    total_income = cashflow_income
    recovery_income = zero
    for order_id in set(order_ids):
        totals = noncash_by_order.get(order_id)
        if totals is not None:
            total_income += totals.recovery_income
            total_expense += totals.recovery_cost
            recovery_income += totals.recovery_income
    return ExecutionFinanceSummaryOut(
        cashflow_income=cashflow_income,
        rebate_income=rebate_income,
        recovery_income=recovery_income,
        total_income=total_income,
        total_expense=total_expense,
        net_amount=total_income - total_expense,
    )
