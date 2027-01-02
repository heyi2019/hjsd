"""损益按订单核算日计人员分润，手工工资按项目日期计入，均与支付进度无关。"""
from collections import defaultdict
from decimal import Decimal

from sqlalchemy import and_, select

from app.business.profit_allocation.rules.distribution import personnel_distribution
from app.business.profit_allocation.rules.matching import rules_for_orders
from app.business.profit_allocation.terms import AllocationCandidate, AllocationLine
from app.core.money import ZERO
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.finance.payroll.calculation import PAYROLL_START_DATE
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.profit_allocation import allocation_block_reason


def personnel_costs(session, days, cashflows):
    """仅查询已授权的核算订单。锁薪快照优先，草稿按工资相同的规则和尾差计算。"""
    lock = PayrollOrderLock
    costs = {}
    ids, historical = [], []
    for oid, day in days.items():
        if day < PAYROLL_START_DATE:
            historical.append(oid)
        else:
            ids.append(oid)
    # 起算日只限制未锁分润。售出日更正到起算日前时，仅批量读取已授权订单的锁薪快照。
    if historical:
        snapshots = select(lock.order_id, lock.snapshot["amounts"]).where(order_id_in(lock.order_id, historical))
        for oid, saved in session.execute(snapshots):
            if saved is not None:
                costs[oid] = sum(map(Decimal, saved.values()), ZERO)
    if not ids:
        return costs
    stmt = (select(Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id,
                   lock.snapshot["amounts"], Account.inventory_entry_at, Installment.status, *AllocationLine.columns())
            .select_from(Order).outerjoin(lock, lock.order_id == Order.id)
            .outerjoin(Account, Account.id == Order.account_id)
            .outerjoin(Installment, and_(Installment.order_id == Order.id, Installment.status != "CANCELLED"))
            .outerjoin(OrderProfitAllocation, and_(lock.order_id.is_(None), OrderProfitAllocation.order_id == Order.id))
            .where(order_id_in(Order.id, ids)).order_by(Order.id, OrderProfitAllocation.id))
    orders, entries, profits = {}, {}, {}
    lines = defaultdict(list)
    for oid, number, kind, status, rule_id, saved, entered, contract, *line in session.execute(stmt):
        if saved is not None:
            costs[oid] = sum(map(Decimal, saved.values()), ZERO)
            continue
        income, expense, _ = cashflows.get(oid, (ZERO, ZERO, ZERO))
        profit = income - expense
        if line[0] is None or allocation_block_reason(status, contract, final_with_profit=bool(profit)):
            continue
        orders[oid] = AllocationCandidate(oid, number, kind, status, rule_id)
        profits[oid] = profit
        if entered:
            entries[oid] = entered.date()
        lines[oid].append(AllocationLine(*line))
    rules = rules_for_orders(session, orders.values(), sale_dates={oid: days[oid] for oid in orders},
                             entry_dates=entries, profits=profits, lock_snapshots={})
    for oid, allocations in lines.items():
        rule = rules.get(oid)
        result = personnel_distribution(allocations, profits[oid], rule)
        if result.company_rate is not None and not result.pending:
            costs[oid] = sum(result.by_user.values(), ZERO)
    return costs
