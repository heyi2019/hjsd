"""工资草稿的月度分润来源。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session, aliased, load_only

from app.core.money import ZERO
from app.core.security import PERM_FINANCE_READ, PERM_PAYROLL_READ_ALL, CurrentUser
from app.core.write_revision import write_revision
from app.domain.payroll import PayrollItem, PayrollOrderLock, PayrollPayment, PayrollSettings, PayrollStatement
from app.domain.trade_models.cashflow import Cashflow
from app.domain.users import User
from app.shared.orders.order_filters import order_id_in

from .calculation import calculate_payroll, payroll_summary
from .commission_orders import shares_by_period
from .periods import CommissionPeriod, commission_period


def payroll_overview(session: Session, period: str, *, summary_only: bool = False, viewer: CurrentUser | None = None) -> dict:
    view = period_commissions(session, period, viewer=viewer, summary_only=summary_only)
    settings = session.get(PayrollSettings, 1)
    view["summary"] = payroll_summary(
        view["items"], date.fromisoformat(view["period_end"]),
        payday=settings.payday if settings else None, today=date.today(),
    )
    return view


def _prior_carry(session: Session, start: date, employee_id: int | None = None) -> dict[int, Decimal]:
    """只向最近锁定期之后结转。倒序补发时，后期快照已承接当时的欠款。"""
    statement = PayrollStatement
    latest = select(statement.user_id, statement.month, statement.snapshot["next_carry"].as_string()).where(
        statement.locked_at.is_not(None),
    ).ext(distinct_on(statement.user_id)).order_by(statement.user_id, statement.month.desc())
    if employee_id is not None:
        latest = latest.where(statement.user_id == employee_id)
    return {uid: Decimal(amount or "0") for uid, month, amount in session.execute(latest) if month < start}


def _payment_vouchers(flow: Cashflow, deduction: Cashflow | None) -> dict:
    # 早期工资有仅扣款退回一张凭证的情形。
    refund_only = flow.category == "工资扣款退回"
    if refund_only:
        deduction = flow
    return {
        "gross_amount": "0.00" if refund_only else str(flow.amount),
        "deduction_cashflow_id": deduction.id if deduction else None,
        "deduction_flow_no": deduction.flow_no if deduction else None,
        "deduction_amount": (str(deduction.amount if deduction.direction == "IN" else -deduction.amount)
                             if deduction else "0.00"),
    }


def _statement_payments(session: Session, locked_ids: list[int], viewer: CurrentUser | None, *,
                         summary_only: bool) -> tuple[dict[int, Decimal], dict[int, list[dict]]]:
    """实发合计涵盖全部有效付款。账户权限只裁剪明细凭证，不影响余额与版本。"""
    paid = defaultdict(lambda: ZERO)
    vouchers = defaultdict(list)
    if not locked_ids:
        return paid, vouchers
    if summary_only:
        paid.update(session.execute(
            select(PayrollPayment.statement_id, func.sum(PayrollPayment.amount))
            .where(PayrollPayment.statement_id.in_(locked_ids), PayrollPayment.voided_at.is_(None))
            .group_by(PayrollPayment.statement_id)
        ).all())
        return paid, vouchers

    deduction_flow = aliased(Cashflow)
    for payment, flow, deduction in session.execute(select(PayrollPayment, Cashflow, deduction_flow).options(
        load_only(deduction_flow.id, deduction_flow.pool_id, deduction_flow.flow_no, deduction_flow.amount, deduction_flow.direction),
        load_only(Cashflow.id, Cashflow.flow_no, Cashflow.pool_id, Cashflow.occurred_on, Cashflow.note, Cashflow.amount, Cashflow.category, Cashflow.direction),
    ).join(
        Cashflow, Cashflow.id == PayrollPayment.cashflow_id).outerjoin(
        deduction_flow, deduction_flow.id == PayrollPayment.deduction_cashflow_id).where(
        PayrollPayment.statement_id.in_(locked_ids)).order_by(PayrollPayment.id)):
        if payment.voided_at is None:
            paid[payment.statement_id] += payment.amount
        if viewer is not None and not (
            viewer.has(PERM_FINANCE_READ) and viewer.can_see_pool(flow.pool_id)
            and (deduction is None or viewer.can_see_pool(deduction.pool_id))
        ):
            continue
        vouchers[payment.statement_id].append({
            "id": payment.id, "cashflow_id": flow.id, "flow_no": flow.flow_no, "pool_id": flow.pool_id,
            "occurred_on": flow.occurred_on.isoformat(), "amount": str(payment.amount),
            **_payment_vouchers(flow, deduction),
            "operator": payment.created_by, "note": flow.note,
            "voided_at": payment.voided_at.isoformat() if payment.voided_at else None,
        })
    return paid, vouchers


def payment_totals(session: Session, statement_id: int) -> tuple[Decimal, Decimal]:
    """续发按工资单一次汇总实发和已入账扣款。历史退回可能只有一张支出凭证。"""
    payment = PayrollPayment
    flow_id = func.coalesce(payment.deduction_cashflow_id, payment.cashflow_id)
    deduction = case(
        (Cashflow.category == "工资扣款退回", -Cashflow.amount),
        (payment.deduction_cashflow_id.is_not(None), Cashflow.amount),
        else_=ZERO,
    )
    paid, credited = session.execute(
        select(func.sum(payment.amount), func.sum(deduction))
        .select_from(payment).join(Cashflow, Cashflow.id == flow_id)
        .where(payment.statement_id == statement_id, payment.voided_at.is_(None))
    ).one()
    return paid or ZERO, credited or ZERO


def _locked_row(snapshot: dict, paid: Decimal) -> dict:
    payable = Decimal(snapshot["payable"])
    remaining = payable - paid
    status = "SETTLED" if payable == 0 else "PAID" if remaining == 0 else "PARTIAL" if paid else "UNPAID"
    gross = Decimal(snapshot["result"]) + Decimal(snapshot["deduction"]) - Decimal(snapshot.get("deduction_adjustment", "0"))
    saved = {key: value for key, value in snapshot.items()
             if key not in {"adjustment", "deduction_adjustment", "adjustments", "pending_adjustments"}}
    return {**saved, "gross": str(max(ZERO, gross)), "paid": str(paid), "remaining": str(remaining), "status": status}


def _apply_revision(period: str, row: dict, directions: dict[int, str]) -> None:
    # 旧工资单从订单锁补齐整单盈亏方向，不改写历史快照。账户权限和摘要裁剪不影响版本。
    row["orders"] = [
        {**detail, "direction": directions.get(detail["order_id"], detail.get("direction"))}
        for detail in row.get("orders", [])
    ]
    row["revision"] = write_revision(period, {key: value for key, value in row.items()
                                              if key not in {"payments", "revision", "user_name"}})


def locked_payment_revision(session: Session, period: CommissionPeriod, snapshot: dict, paid: Decimal) -> str:
    row = _locked_row(snapshot, paid)
    ids = [detail["order_id"] for detail in row.get("orders", [])]
    directions = {}
    if ids:
        lock = PayrollOrderLock
        directions = {oid: "LOSS" if Decimal(profit) < 0 else "PROFIT" for oid, profit in session.execute(
            select(lock.order_id, lock.snapshot["profit"].as_string())
            .where(lock.month == period.start, order_id_in(lock.order_id, ids))
        )}
    _apply_revision(period.key, row, directions)
    return row["revision"]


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
    prior = _prior_carry(session, start, employee_id)
    items_by_statement = defaultdict(list)
    draft_ids = [row.id for row in current.values() if not row.locked_at]
    locked_ids = [row.id for row in current.values() if row.locked_at]
    if draft_ids:
        for item in session.scalars(select(PayrollItem).where(
            PayrollItem.statement_id.in_(draft_ids), PayrollItem.deleted_at.is_(None),
        ).order_by(PayrollItem.id)):
            items_by_statement[item.statement_id].append(item)
    paid_by_statement, vouchers = _statement_payments(session, locked_ids, viewer, summary_only=summary_only)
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
            row = _locked_row(statement.snapshot, paid_by_statement[statement.id])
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
        _apply_revision(period.key, item, shares.directions)
        if summary_only:
            item["detail_required"] = True
            item["pending_order_count"] = len(item.get("pending_orders", []))
            for key in ("order_ids", "orders", "pending_orders", "items", "payments"):
                item.pop(key, None)
    return {"month": period.key, "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(), "items": items, "unidentified_pending_orders": [] if personal else shares.unidentified}
