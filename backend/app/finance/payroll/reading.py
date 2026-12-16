"""工资草稿的月度分润来源。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.business.profit_allocation.rule_distribution import distribution_for_rule
from app.business.profit_allocation.candidates import allocation_candidates_by_order
from app.business.profit_allocation.rules import rules_for_orders
from app.business.profit_allocation.terms import company_rate_for_order
from app.domain.trade_models.cashflow import Cashflow, OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.domain.payroll import PayrollItem, PayrollOrderLock, PayrollPayment, PayrollSettings, PayrollStatement
from app.domain.users import User
from app.shared.orders.order_amounts import order_cashflow_profit_by_order
from app.shared.orders.order_sale import order_sale_dates, recognized_sale_date_expression
from app.shared.orders.profit_allocation import allocation_block_reasons
from app.shared.reminder_config import read_reminder_config

from .calculation import PAYROLL_START_DATE, calculate_payroll, payroll_summary
from .periods import commission_period


def payroll_overview(session: Session, period: str) -> dict:
    view = period_commissions(session, period)
    settings = session.get(PayrollSettings, 1)
    view["summary"] = payroll_summary(
        view["items"], date.fromisoformat(view["period_end"]),
        payday=settings.payday if settings else None, today=date.today(),
    )
    return view


def period_commissions(session: Session, period: str) -> dict:
    start, end, first_period_start = commission_period(session, period)
    sale_date = recognized_sale_date_expression()
    locked_in_month = select(PayrollOrderLock.order_id).where(PayrollOrderLock.month == start)
    locked_elsewhere = select(PayrollOrderLock.order_id).where(PayrollOrderLock.month != start)
    orders = list(session.scalars(select(Order).where(or_(
        (sale_date >= max(start, PAYROLL_START_DATE)) & (sale_date < end) & Order.id.not_in(locked_elsewhere),
        Order.id.in_(locked_in_month),
    )).order_by(Order.id)))
    # 锁定订单只读取发薪快照，不再按当前的合约和分润规则重算。
    locked = {row.order_id: row for row in session.scalars(select(PayrollOrderLock).where(
        PayrollOrderLock.order_id.in_([order.id for order in orders])))} if orders else {}
    unlocked = [order for order in orders if order.id not in locked]
    blocked = allocation_block_reasons(session, unlocked)
    eligible = [order for order in unlocked if blocked[order.id] is None]
    ids = [order.id for order in eligible]
    rows = defaultdict(list)
    if ids:
        for row in session.scalars(select(OrderProfitAllocation).where(
            OrderProfitAllocation.order_id.in_(ids)).order_by(OrderProfitAllocation.id)):
            rows[row.order_id].append(row)
    profits = order_cashflow_profit_by_order(session, order_ids=ids) if ids else {}
    sale_dates = order_sale_dates(session, ids)
    profit_start = read_reminder_config(session)["profit_start_date"]
    rules = rules_for_orders(session, eligible, sale_dates=sale_dates, profits=profits)
    amounts = defaultdict(lambda: Decimal("0.00"))
    order_ids = defaultdict(set)
    details = defaultdict(list)
    pending = defaultdict(list)
    unidentified = []
    issues = []
    for order in orders:
        if order.id in locked:
            for uid, amount in locked[order.id].snapshot["amounts"].items():
                amounts[int(uid)] += Decimal(amount)
                order_ids[int(uid)].add(order.id)
                details[int(uid)].append({"order_id": order.id, "order_no": order.order_no,
                                          "amount": amount, "rule": locked[order.id].snapshot["rule_type"]})
            continue
        if blocked[order.id] is not None:
            continue
        configured = rows[order.id]
        profit = profits.get(order.id, Decimal("0.00"))
        rate = company_rate_for_order(profit, rule=rules.get(order.id), allocations=configured)
        _, distribution, _, needs_adjustment = distribution_for_rule(configured, profit, rate, rules.get(order.id))
        if not configured or rate is None or needs_adjustment:
            if profit_start and order.id in sale_dates and sale_dates[order.id] < profit_start:
                continue
            reason = "待调整" if needs_adjustment else "未配置"
            people = {row.user_id for row in configured if row.user_id is not None}
            issues.append((order, reason, people, not configured or rate is None))
            continue
        by_person = defaultdict(lambda: Decimal("0.00"))
        for row in configured:
            if row.user_id is not None:
                by_person[row.user_id] += distribution[row.id]
        for uid, value in by_person.items():
            amounts[uid] += value
            order_ids[uid].add(order.id)
            details[uid].append({"order_id": order.id, "order_no": order.order_no,
                                 "amount": str(value), "rule": rules[order.id].rule_type})

    candidates = allocation_candidates_by_order(session, [order for order, _, people, _ in issues if not people])
    for order, reason, people, unresolved in issues:
        if not people:
            people = {uid for group in candidates[order.id].values() for uid in group}
        issue = {"order_id": order.id, "order_no": order.order_no, "reason": reason}
        for uid in people:
            pending[uid].append(issue)
        # 未配置时尚不能断定最终收益人员，不能按候选人推断其他员工无关。
        if not people or unresolved:
            unidentified.append(issue)
    statements = list(session.scalars(select(PayrollStatement).where(PayrollStatement.month <= start)
                                      .order_by(PayrollStatement.month.desc())))
    current = {row.user_id: row for row in statements if row.month == start}
    prior = {}
    for statement in statements:
        if first_period_start <= statement.month < start and statement.locked_at and statement.user_id not in prior:
            prior[statement.user_id] = statement
    items_by_statement = defaultdict(list)
    payments_by_statement = defaultdict(list)
    statement_ids = [row.id for row in current.values()]
    if statement_ids:
        for item in session.scalars(select(PayrollItem).where(PayrollItem.statement_id.in_(statement_ids), PayrollItem.deleted_at.is_(None))):
            items_by_statement[item.statement_id].append(item)
        for payment, flow in session.execute(select(PayrollPayment, Cashflow).join(
            Cashflow, Cashflow.id == PayrollPayment.cashflow_id).where(
            PayrollPayment.statement_id.in_(statement_ids)).order_by(PayrollPayment.id)):
            payments_by_statement[payment.statement_id].append((payment, flow))
    user_ids = set(amounts) | set(pending) | set(current) | {
        uid for uid, row in prior.items() if Decimal((row.snapshot or {}).get("next_carry", "0")) > 0
    }
    users = session.scalars(select(User).where(User.id.in_(user_ids)).order_by(User.id)).all()
    items = []
    for user in users:
        statement = current.get(user.id)
        if statement and statement.locked_at:
            entries = payments_by_statement[statement.id]
            paid = sum((payment.amount for payment, _ in entries if payment.voided_at is None), Decimal("0.00"))
            payable = Decimal(statement.snapshot["payable"])
            remaining = payable - paid
            status = "SETTLED" if payable == 0 else "PAID" if remaining == 0 else "PARTIAL" if paid else "UNPAID"
            saved = {key: value for key, value in statement.snapshot.items() if key not in {"adjustment", "deduction_adjustment", "adjustments", "pending_adjustments"}}
            items.append({**saved, "gross": str(max(Decimal("0.00"), Decimal(statement.snapshot["result"]) + Decimal(statement.snapshot["deduction"]) - Decimal(statement.snapshot.get("deduction_adjustment", "0")))),
                          "paid": str(paid), "remaining": str(remaining), "status": status,
                          "payments": [{"id": payment.id, "cashflow_id": flow.id, "flow_no": flow.flow_no, "pool_id": flow.pool_id,
                                        "occurred_on": flow.occurred_on.isoformat(), "amount": str(payment.amount),
                                        "operator": payment.created_by, "note": flow.note,
                                        "voided_at": payment.voided_at.isoformat() if payment.voided_at else None}
                                       for payment, flow in entries]})
            continue
        entries = items_by_statement[statement.id] if statement else []
        bonus = sum((item.amount for item in entries if item.kind == "BONUS"), Decimal("0.00"))
        deduction = sum((item.amount for item in entries if item.kind == "DEDUCTION"), Decimal("0.00"))
        carry = Decimal((prior[user.id].snapshot or {}).get("next_carry", "0")) if user.id in prior else Decimal("0")
        profit = amounts[user.id]
        result = calculate_payroll(profit=profit, bonus=bonus, deduction=deduction,
                                   carry=carry)
        items.append({"user_id": user.id, "user_name": user.display_name or user.username,
                      "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(),
                      "profit": str(profit), "bonus": str(bonus), "deduction": str(deduction),
                      "carry": str(carry), "gross": str(max(Decimal("0.00"), result.result + deduction)), "payable": str(result.payable), "result": str(result.result),
                      "next_carry": str(result.next_carry), "locked_at": None,
                      "order_ids": sorted(order_ids[user.id]),
                      "orders": details[user.id],
                      "items": [{"id": entry.id, "name": entry.project_name, "kind": entry.kind,
                                 "amount": str(entry.amount), "note": entry.note} for entry in entries],
                      "pending_orders": pending[user.id], "paid": "0.00", "remaining": str(result.payable),
                      "status": "DRAFT", "payments": []})
    # 个人分润为零时仍须区分整单盈亏。旧工资单从订单结算快照补齐方向，不改写历史快照。
    directions = {oid: "LOSS" if value < 0 else "PROFIT" for oid, value in profits.items()}
    for oid, lock in locked.items():
        directions[oid] = "LOSS" if Decimal(lock.snapshot["profit"]) < 0 else "PROFIT"
    for item in items:
        item["orders"] = [
            {**detail, "direction": directions.get(detail["order_id"], detail.get("direction"))}
            for detail in item.get("orders", [])
        ]
    return {"month": period, "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(), "items": items, "unidentified_pending_orders": unidentified}
