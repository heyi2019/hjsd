"""按期次和员工组装工资草稿、锁定明细与摘要。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import PERM_PAYROLL_READ_ALL, CurrentUser
from app.domain.payroll import PayrollItem, PayrollSettings, PayrollStatement
from app.domain.users import User

from .calculation import calculate_payroll, payroll_summary
from .commission_orders import shares_by_period
from .payments import statement_payments
from .periods import CommissionPeriod, commission_period
from .snapshots import apply_revision, locked_row, prior_carry


def payroll_overview(session: Session, period: str, *, summary_only: bool = False, viewer: CurrentUser | None = None) -> dict:
    view = period_commissions(session, period, viewer=viewer, summary_only=summary_only)
    settings = session.get(PayrollSettings, 1)
    view["summary"] = payroll_summary(
        view["items"], date.fromisoformat(view["period_end"]),
        payday=settings.payday if settings else None, today=date.today(),
    )
    return view


def period_commissions(session: Session, period: str | CommissionPeriod, *, employee_id: int | None = None,
                       viewer: CurrentUser | None = None, summary_only: bool = False) -> dict:
    personal = viewer is not None and not viewer.has(PERM_PAYROLL_READ_ALL)
    if personal:
        employee_id = viewer.id
    if isinstance(period, str):
        period = commission_period(session, period)
    start, end = period.start, period.end
    shares = shares_by_period(session, [*period.earlier, start], end, last_only=True)[start]
    statement_query = select(PayrollStatement).where(PayrollStatement.month == start)
    if employee_id is not None:
        statement_query = statement_query.where(PayrollStatement.user_id == employee_id)
    current = {row.user_id: row for row in session.scalars(statement_query)}
    prior = prior_carry(session, start, employee_id)
    items_by_statement = defaultdict(list)
    draft_ids = [row.id for row in current.values() if not row.locked_at]
    locked_ids = [row.id for row in current.values() if row.locked_at]
    if draft_ids:
        for item in session.scalars(select(PayrollItem).where(
            PayrollItem.statement_id.in_(draft_ids), PayrollItem.deleted_at.is_(None),
        ).order_by(PayrollItem.id)):
            items_by_statement[item.statement_id].append(item)
    paid_by_statement, vouchers = statement_payments(session, locked_ids, viewer, summary_only=summary_only)
    user_ids = set(shares.amounts) | set(shares.pending) | set(current) | {
        uid for uid, amount in prior.items() if amount > 0
    }
    if employee_id is not None:
        user_ids.intersection_update({employee_id})
    users = session.execute(select(User.id, User.display_name, User.username)
                            .where(User.id.in_(user_ids)).order_by(User.id))
    items = []
    for user in users:
        statement = current.get(user.id)
        if statement and statement.locked_at:
            row = locked_row(statement.snapshot, paid_by_statement[statement.id])
            row["payments"] = vouchers[statement.id]
            items.append(row)
            continue
        entries = items_by_statement[statement.id] if statement else []
        bonus = sum((item.amount for item in entries if item.kind == "BONUS"), Decimal("0.00"))
        deduction = sum((item.amount for item in entries if item.kind == "DEDUCTION"), Decimal("0.00"))
        carry = prior.get(user.id, Decimal("0"))
        profit = shares.amounts[user.id]
        result = calculate_payroll(profit=profit, bonus=bonus, deduction=deduction,
                                   carry=carry)
        items.append({"user_id": user.id, "user_name": user.display_name or user.username,
                      "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(),
                      "profit": str(profit), "bonus": str(bonus), "deduction": str(deduction),
                      "carry": str(carry), "gross": str(max(Decimal("0.00"), result.result + deduction)), "payable": str(result.payable), "result": str(result.result),
                      "next_carry": str(result.next_carry), "locked_at": None,
                      "order_ids": [detail["order_id"] for detail in shares.details[user.id]],
                      "orders": shares.details[user.id],
                      "items": [{"id": entry.id, "name": entry.project_name, "kind": entry.kind,
                                 "amount": str(entry.amount), "note": entry.note} for entry in entries],
                      "pending_orders": shares.pending[user.id], "paid": "0.00", "remaining": str(result.payable),
                      "status": "DRAFT", "payments": []})
    for item in items:
        apply_revision(period.key, item, shares.directions)
        if summary_only:
            item["detail_required"] = True
            item["pending_order_count"] = len(item.get("pending_orders", []))
            for key in ("order_ids", "orders", "pending_orders", "items", "payments"):
                item.pop(key, None)
    return {"month": period.key, "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(), "items": items, "unidentified_pending_orders": [] if personal else shares.unidentified}
