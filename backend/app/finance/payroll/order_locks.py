"""工资结算时固化订单整单分润及其计算配置。"""
from collections import defaultdict
from datetime import date
from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session, load_only

from app.business.profit_allocation.rules.distribution import personnel_distribution
from app.business.profit_allocation.rules.matching import rules_for_orders
from app.business.profit_allocation.terms import AllocationLine
from app.core.errors import Validation
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.profit_allocation import allocation_date_expression, allocation_dates


def lock_orders(session: Session, order_ids: list[int], *, month, actor: str,
                deferred: dict[int, str] | None = None) -> None:
    if not order_ids:
        return
    # 按固定顺序取得订单行锁，再单独读取工资锁，才能看到等待期间其他发薪事务提交的快照。
    orders = session.scalars(
        select(Order).options(load_only(Order.id, Order.profit_rule_id))
        .where(order_id_in(Order.id, order_ids)).order_by(Order.id).with_for_update()
    ).all()
    existing = set(session.scalars(select(PayrollOrderLock.order_id).where(
        order_id_in(PayrollOrderLock.order_id, order_ids),
    )))
    orders = [order for order in orders if order.id not in existing]
    if not orders:
        return
    ids = [order.id for order in orders]
    profits = order_cashflow_profit_by_order(session, order_ids=ids)
    rules = rules_for_orders(
        session, orders, sale_dates=allocation_dates(session, ids), profits=profits, lock_snapshots={},
    )
    rows_by_order = defaultdict(list)
    lines = select(*AllocationLine.columns()).where(
        order_id_in(OrderProfitAllocation.order_id, ids),
    ).order_by(OrderProfitAllocation.id)
    for values in session.execute(lines):
        row = AllocationLine(*values)
        rows_by_order[row.order_id].append(row)
    for order in orders:
        rows = rows_by_order[order.id]
        profit = profits.get(order.id, Decimal("0.00"))
        rule = rules.get(order.id)
        rows, rate, amounts, rates, pending, by_user = personnel_distribution(rows, profit, rule)
        if not rows or rate is None or pending:
            raise Validation("存在未配置或待调整的分润，请先处理")
        order.profit_rule_id = rule.id
        snapshot = {
            **({"deferred_from": deferred[order.id]} if deferred and order.id in deferred else {}),
            "profit": str(profit), "rule_type": rule.rule_type,
            "profit_rate": str(rule.profit_rate) if rule.profit_rate is not None else None,
            "loss_rate": str(rule.loss_rate) if rule.loss_rate is not None else None,
            "company_rate": str(rate), "amounts": {str(k): str(v) for k, v in by_user.items()},
            "row_amounts": {str(k): str(v) for k, v in amounts.items()},
            "row_rates": {str(k): str(v) for k, v in rates.items()},
            "rows": [{"id": row.id, "user_id": row.user_id, "role": row.role,
                      "allocation_type": row.allocation_type, "allocation_rate": str(row.allocation_rate),
                      "allocation_amount": str(row.allocation_amount)} for row in rows],
        }
        session.add(PayrollOrderLock(order_id=order.id, month=month, snapshot=snapshot,
                                     created_by=actor, updated_by=actor))
    session.flush()


def lock_period_orders(db: Session, start: date, end: date) -> None:
    sale_date = allocation_date_expression()
    prior_locked = select(PayrollOrderLock.order_id).where(PayrollOrderLock.month < end)
    list(db.scalars(select(Order.id).where(or_((sale_date >= start) & (sale_date < end), Order.id.in_(prior_locked)))
                    .order_by(Order.id).with_for_update()))
