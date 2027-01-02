"""工资期次的订单分润：锁定订单取发薪快照，其他订单按本期有效售出日核算。"""
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session, load_only

from app.business.profit_allocation.candidates import allocation_candidates_by_order
from app.business.profit_allocation.rules.distribution import personnel_distribution
from app.business.profit_allocation.rules.matching import rules_for_orders
from app.business.profit_allocation.terms import AllocationCandidate, AllocationLine
from app.core.money import ZERO
from app.domain.enums import InstallmentStatus, OrderStatus
from app.domain.payroll import PayrollOrderLock, PayrollStatement
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.order_sale import latest_posted_sales
from app.shared.orders.profit_allocation import allocation_block_reason, allocation_date_expression
from app.shared.reminder_config import read_reminder_config

from .calculation import PAYROLL_START_DATE


@dataclass
class PeriodShares:
    amounts: dict[int, Decimal] = field(default_factory=lambda: defaultdict(lambda: ZERO))
    details: dict[int, list[dict]] = field(default_factory=lambda: defaultdict(list))
    pending: dict[int, list[dict]] = field(default_factory=lambda: defaultdict(list))
    unidentified: list[dict] = field(default_factory=list)
    directions: dict[int, str] = field(default_factory=dict)


def _commission_orders(locked_months: list[date], draft_start: date, end: date):
    # 每单最多一份工资锁。本期锁单不再依赖当前售出记录，其他期锁单直接排除。
    lock = PayrollOrderLock
    unlocked = lock.order_id.is_(None)
    sale = latest_posted_sales()
    # 先选整单最后有效售出，再按草稿范围缩小候选。取消按取消日另算，锁单只认快照期次。
    start = max(draft_start, PAYROLL_START_DATE)
    eligible = or_(
        Order.status == OrderStatus.CANCELLED.value,
        and_(Order.status.in_((OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value)),
             sale.c.occurred_on >= start, sale.c.occurred_on < end),
    )
    dated = (
        select(
            Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id, Order.account_id,
            case((unlocked, allocation_date_expression(sale_date=sale.c.occurred_on))).label("sold_on"),
            lock.month.label("locked_month"), lock.snapshot["amounts"].label("amounts"),
            lock.snapshot["profit"].as_string().label("profit"),
            lock.snapshot["rule_type"].as_string().label("rule_type"),
            lock.snapshot["deferred_from"].as_string().label("deferred_from"),
        )
        .outerjoin(lock, lock.order_id == Order.id)
        .outerjoin(sale, and_(unlocked, sale.c.order_id == Order.id))
        .where(or_(and_(unlocked, eligible), lock.month.in_(locked_months)))
        .cte("payroll_orders").prefix_with("MATERIALIZED")
    )
    order = dated.c
    draft = order.locked_month.is_(None)
    line = OrderProfitAllocation
    # 已锁单不关联当前分配或合约。有效分期合约有单订单唯一约束，忽略已取消历史。
    return (
        select(
            order.id, order.order_no, order.order_type, order.status, order.profit_rule_id,
            order.sold_on, order.locked_month, order.amounts, order.profit, order.rule_type,
            order.deferred_from, Installment.status, Account.inventory_entry_at, *AllocationLine.columns(),
        )
        .outerjoin(Installment, and_(draft, Installment.order_id == order.id,
                                     Installment.status != InstallmentStatus.CANCELLED.value))
        .outerjoin(Account, and_(draft, Account.id == order.account_id))
        .outerjoin(line, and_(draft, line.order_id == order.id))
        .where(or_(order.locked_month.is_not(None),
                   and_(order.sold_on >= start, order.sold_on < end)))
        .order_by(order.id, line.id)
        .execution_options(yield_per=2048)
    )


def _draft_destination(starts: list[date], original: date, lines: list[AllocationLine],
                       last_locks: dict[int, date]) -> date | None:
    """整单顺延至参与人最近锁薪后的首期，超出查询范围时返回 None。"""
    latest = max((last_locks[line.user_id] for line in lines if line.user_id in last_locks), default=None)
    if latest is None or latest < original:
        return original
    index = bisect_right(starts, latest)
    return starts[index] if index < len(starts) else None


def shares_by_period(session: Session, starts: list[date], end: date, *, last_only: bool = False, drafts_only: bool = False,
                     last_locks: dict[int, date] | None = None,
                     batch_starts: frozenset[date] = frozenset()) -> dict[date, PeriodShares]:
    """发薪前置校验取全部期次，单期查询只取最后一期及可能顺延至该期的草稿。"""
    if not starts:
        return {}
    # 全员批次只封存选中日期。先排除批次再取每人最近的单人结算，避免旧锁被后续批次遮住。
    # 手动补算空档只看选区之前的单人结算，负工资结转仍使用全部锁薪记录。
    if last_locks is None or any(month in batch_starts or (drafts_only and month >= starts[-1])
                                 for month in last_locks.values()):
        month = PayrollStatement.month
        query = select(PayrollStatement.user_id, func.max(month)).where(
            PayrollStatement.locked_at.is_not(None), month >= starts[0],
        )
        if batch_starts:
            query = query.where(month.not_in(batch_starts))
        if drafts_only:
            query = query.where(month < starts[-1])
        last_locks = dict(session.execute(query.group_by(PayrollStatement.user_id)).all())
    target_months = starts[-1:] if last_only else starts
    periods = {start: PeriodShares() for start in target_months}
    draft_start = starts[0]
    if last_only and len(starts) > 1:
        # 顺延只进入最近锁薪之后的第一期，无人的最近锁薪落在上期时可跳过全部旧草稿。
        if starts[-2] not in batch_starts and not any(starts[-2] <= month < starts[-1] for month in last_locks.values()):
            draft_start = starts[-1]
    original_period = {}
    orders: dict[int, AllocationCandidate] = {}
    locked = {}
    sale_dates = {}
    entry_dates = {}
    rows = defaultdict(list)
    for (oid, number, kind, status, rule_id, sold_on, locked_month, amounts, profit, rule_type,
         deferred_from, contract, entered_at, *line) in session.execute(_commission_orders([] if drafts_only else target_months, draft_start, end)):
        if oid not in orders:
            if locked_month is not None:
                original_period[oid] = locked_month
                locked[oid] = (amounts, rule_type, deferred_from)
                periods[locked_month].directions[oid] = "LOSS" if Decimal(profit) < 0 else "PROFIT"
            elif allocation_block_reason(status, contract, final_with_profit=sold_on is not None) is None:
                original_period[oid] = starts[bisect_right(starts, sold_on) - 1]
                sale_dates[oid] = sold_on
                if entered_at is not None:
                    entry_dates[oid] = entered_at.date()
            else:
                continue
            orders[oid] = AllocationCandidate(oid, number, kind, status, rule_id)
        if line[0] is not None:
            rows[oid].append(AllocationLine(*line))

    # 未确认的订单仍在原期提示，不能提前排除本期草稿。
    # 已封存日期补录的整单顺延到首个未核算区间，包括原批次没有工资单的员工。
    next_open = {}
    destination = None
    for day in reversed(starts):
        if day in batch_starts:
            next_open[day] = destination
        else:
            destination = day
    destinations = {}
    for oid in sale_dates:
        target = _draft_destination(starts, original_period[oid], rows.get(oid, []), last_locks)
        destinations[oid] = next_open.get(target, target)
    if last_only:
        sale_dates = {oid: day for oid, day in sale_dates.items()
                      if original_period[oid] in periods or destinations[oid] in periods}
    profits = order_cashflow_profit_by_order(session, order_ids=sale_dates) if sale_dates else {}
    # 已从同一条查询中排除锁单，不再为草稿重查工资锁。
    rules = rules_for_orders(
        session, (orders[oid] for oid in sale_dates), sale_dates=sale_dates, profits=profits,
        entry_dates=entry_dates, lock_snapshots={},
    )
    profit_start = read_reminder_config(session)["profit_start_date"] if sale_dates else None
    issues = []
    for oid, order in orders.items():
        original = original_period[oid]
        if oid in locked:
            shares = periods[original]
            amounts, rule_type, deferred_from = locked[oid]
            for uid, amount in amounts.items():
                shares.amounts[int(uid)] += Decimal(amount)
                shares.details[int(uid)].append({"order_id": oid, "order_no": order.order_no,
                                                 "amount": amount, "rule": rule_type,
                                                 **({"deferred_from": deferred_from} if deferred_from else {})})
            continue
        if oid not in sale_dates:
            continue
        configured = rows.get(oid, [])
        profit = profits.get(oid, ZERO)
        if order.status == "CANCELLED" and not profit:
            continue
        if original in periods and oid in profits:
            periods[original].directions[oid] = "LOSS" if profit < 0 else "PROFIT"
        rule = rules.get(oid)
        result = personnel_distribution(configured, profit, rule)
        if not configured or result.company_rate is None or result.pending:
            if original not in periods or (profit_start and sale_dates[oid] < profit_start):
                continue
            people = {row.user_id for row in configured if row.user_id is not None}
            reason = "待调整" if result.pending else "未配置"
            issues.append((order, reason, people, not configured or result.company_rate is None))
            continue
        target = destinations[oid]
        if target not in periods:
            continue
        shares = periods[target]
        extra = {}
        if target != original:
            if original in periods:
                periods[original].directions.pop(oid, None)
            shares.directions[oid] = "LOSS" if profit < 0 else "PROFIT"
            extra["deferred_from"] = original.isoformat()
        for uid, value in result.by_user.items():
            shares.amounts[uid] += value
            shares.details[uid].append({"order_id": oid, "order_no": order.order_no,
                                        "amount": str(value), "rule": rule.rule_type, **extra})

    # 只为尚无明确人员的订单补查表单负责人和动作记录。
    missing = [order.id for order, _, people, _ in issues if not people]
    candidates = {}
    if missing:
        sources = session.scalars(select(Order).where(order_id_in(Order.id, missing)).options(
            load_only(Order.id, Order.order_type, Order.created_by, Order.form_extra),
        )).all()
        candidates = allocation_candidates_by_order(session, sources)
    for order, reason, people, unresolved in issues:
        shares = periods[original_period[order.id]]
        if not people:
            people = {uid for group in candidates[order.id].values() for uid in group}
        issue = {"order_id": order.id, "order_no": order.order_no, "reason": reason}
        for uid in people:
            shares.pending[uid].append(issue)
        # 未配置时不能按候选人推断其他员工无关。
        if not people or unresolved:
            shares.unidentified.append(issue)
    return periods
