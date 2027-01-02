"""按期次和员工组装工资草稿、锁定明细与摘要。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import and_, select, true
from sqlalchemy.orm import Session

from app.core.security import PERM_PAYROLL_READ_ALL, CurrentUser
from app.domain.payroll import PayrollItem, PayrollProject, PayrollSettings, PayrollStatement
from app.domain.users import User

from .calculation import calculate_payroll, payroll_summary
from .commission_orders import PeriodShares, shares_by_period
from .payments import statement_payments
from .periods import CommissionPeriod, accounting_start, commission_period
from .snapshots import apply_revision, latest_locked_statements, locked_directions, locked_row, prior_carry


def payroll_overview(session: Session, period: str | CommissionPeriod, *, summary_only: bool = False, viewer: CurrentUser | None = None) -> dict:
    view = period_commissions(session, period, viewer=viewer, summary_only=summary_only)
    payday = session.scalar(select(PayrollSettings.payday).where(PayrollSettings.id == 1))
    return _with_summary(view, payday)


def _with_summary(view: dict, payday: int | None) -> dict:
    view["summary"] = payroll_summary(
        view["items"], date.fromisoformat(view["period_end"]), payday=payday, today=date.today(),
    )
    return view


def payroll_entry(session: Session, period: CommissionPeriod, viewer: CurrentUser) -> dict:
    salary = period_commissions(session, period, viewer=viewer, summary_only=True)
    # 标量子查询恒有一行，未设置发薪日或项目为空时仍能独立返回另一项。
    payday = select(PayrollSettings.payday).where(PayrollSettings.id == 1).scalar_subquery()
    settings = select(payday.label("payday")).subquery()
    project = PayrollProject
    rows = session.execute(
        select(settings.c.payday, project.id, project.name, project.kind, project.active)
        .select_from(settings).outerjoin(project, true()).order_by(project.id)
    ).all()
    return {
        "start": salary["period_start"], "end": salary["period_end"],
        "salary": _with_summary(salary, rows[0].payday),
        "projects": [{"id": row.id, "name": row.name, "kind": row.kind, "active": row.active}
                     for row in rows if row.id is not None],
    }


def period_commissions(session: Session, period: str | CommissionPeriod, *, employee_id: int | None = None,
                       viewer: CurrentUser | None = None, summary_only: bool = False) -> dict:
    if viewer is not None and not viewer.has(PERM_PAYROLL_READ_ALL):
        employee_id = viewer.id
    if isinstance(period, str):
        period = commission_period(session, period)
    names = None
    batch_confirmed = False
    if employee_id is None:
        statements = select(PayrollStatement).where(PayrollStatement.month == period.start)
        current = {row.user_id: row for row in session.scalars(statements)}
    else:
        # 从员工侧左联，未创建工资单时仍能展示分润或上期结转。
        # 员工没有工资单时也要遵守工作室整批锁定。只读是否已核算，不加载其他员工明细。
        confirmed = select(PayrollStatement.id).where(
            PayrollStatement.month == period.start,
            PayrollStatement.locked_at.is_not(None),
            PayrollStatement.snapshot["batch_end"].as_string().is_not(None),
        ).correlate(None).exists().label("batch_confirmed")
        employee = session.execute(
            select(User.display_name, User.username, PayrollStatement, confirmed)
            .select_from(User)
            .outerjoin(PayrollStatement, and_(PayrollStatement.user_id == User.id,
                                             PayrollStatement.month == period.start))
            .where(User.id == employee_id)
        ).one_or_none()
        batch_confirmed = bool(employee and employee.batch_confirmed)
        names = {employee_id: employee.display_name or employee.username} if employee else {}
        current = {employee_id: employee.PayrollStatement} if employee and employee.PayrollStatement else {}
    return _assemble_period(session, period, current, employee_id=employee_id, viewer=viewer,
                            summary_only=summary_only, names=names, batch_confirmed=batch_confirmed)


def draft_for_settlement(session: Session, period: CommissionPeriod, employee_id: int,
                         statement: PayrollStatement | None) -> dict:
    """工资单已由发放或结算方加锁，保留未归属分润校验，不重复读取工资单。"""
    current = {employee_id: statement} if statement is not None else {}
    return _assemble_period(session, period, current, employee_id=employee_id)


def _assemble_period(session: Session, period: CommissionPeriod, current: dict[int, PayrollStatement], *,
                     employee_id: int | None, viewer: CurrentUser | None = None, summary_only: bool = False,
                     names: dict[int, str] | None = None, selected_items: dict | None = None,
                     batch_confirmed: bool = False) -> dict:
    """读取与首次锁薪使用相同的核算过程；写入方传入已加行锁的工资单。"""
    start, end = period.start, period.end
    statement = current.get(employee_id) if employee_id is not None else None
    # 个人或单人明细只需已锁工资及其订单方向。全员和发放校验仍须识别未归属分润。
    batch_confirmed = batch_confirmed or any((s.snapshot or {}).get("batch_end") for s in current.values())
    if batch_confirmed and (employee_id is None or not statement or not statement.locked_at):
        # 后补订单和新草稿不能进入已确认全员快照。
        current = {uid: s for uid, s in current.items() if s.locked_at}
        shares, prior = PeriodShares(), {}
    elif viewer is not None and statement is not None and statement.locked_at:
        shares = PeriodShares(directions=locked_directions(session, period, statement.snapshot))
        prior = {}
    else:
        starts = [*period.earlier, start]
        # 个人明细只读自己的结转额，分润顺延仍需全员锁定月份。
        latest = latest_locked_statements(session) if employee_id is None else None
        # 自选日期允许补核算空档，后期锁薪不能把本次选中的新订单推到区间外。
        locks = None
        if latest is not None:
            locks = {uid: month for uid, month, _ in latest
                     if month >= starts[0] and (selected_items is None or month < start)}
        shares = shares_by_period(session, starts, end, last_only=True, last_locks=locks)[start]
        prior = prior_carry(session, start, employee_id, latest=latest)
    items_by_statement = defaultdict(list)
    draft_ids = [row.id for row in current.values() if not row.locked_at]
    locked_ids = [row.id for row in current.values() if row.locked_at]
    if draft_ids:
        for item in session.scalars(select(PayrollItem).where(
            PayrollItem.statement_id.in_(draft_ids), PayrollItem.deleted_at.is_(None),
        ).order_by(PayrollItem.id)):
            items_by_statement[item.statement_id].append(item)
    paid_by_statement, vouchers = statement_payments(session, locked_ids, viewer, summary_only=summary_only)
    user_ids = set(shares.amounts) | set(shares.pending) | set(current) | set(selected_items or {}) | {
        uid for uid, amount in prior.items() if amount > 0
    }
    if employee_id is not None:
        user_ids.intersection_update({employee_id})
    if names is None:
        names = {uid: display or username for uid, display, username in session.execute(
            select(User.id, User.display_name, User.username).where(User.id.in_(user_ids)).order_by(User.id)
        )} if user_ids else {}
    items = []
    for uid, name in names.items():
        if uid not in user_ids:
            continue
        statement = current.get(uid)
        if statement and statement.locked_at:
            row = locked_row(statement.snapshot, paid_by_statement[statement.id])
            row["payments"] = vouchers[statement.id]
            items.append(row)
            continue
        entries = items_by_statement[statement.id] if statement else []
        if selected_items is not None:
            entries = selected_items.get(uid, [])
        bonus = sum((item.amount for item in entries if item.kind == "BONUS"), Decimal("0.00"))
        deduction = sum((item.amount for item in entries if item.kind == "DEDUCTION"), Decimal("0.00"))
        carry = prior.get(uid, Decimal("0"))
        profit = shares.amounts[uid]
        result = calculate_payroll(profit=profit, bonus=bonus, deduction=deduction,
                                   carry=carry)
        items.append({"user_id": uid, "user_name": name,
                      "period_start": start.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(),
                      "profit": str(profit), "bonus": str(bonus), "deduction": str(deduction),
                      "carry": str(carry), "gross": str(max(Decimal("0.00"), result.result + deduction)), "payable": str(result.payable), "result": str(result.result),
                      "next_carry": str(result.next_carry), "locked_at": None,
                      "order_ids": [detail["order_id"] for detail in shares.details[uid]],
                      "orders": shares.details[uid],
                      "items": [{"id": entry.id, "name": entry.project_name, "kind": entry.kind,
                                 "recognized_on": (entry.recognized_on or start).isoformat(),
                                 "amount": str(entry.amount), "note": entry.note} for entry in entries],
                      "pending_orders": shares.pending[uid], "paid": "0.00", "remaining": str(result.payable),
                      "status": "DRAFT", "payments": []})
    accounting_day = accounting_start(session, start) if current else start
    for item in items:
        apply_revision(period.key, item, shares.directions)
        # 旧快照的显示日期不参与原锁薪版本计算，也不改写快照。
        if item.get("locked_at"):
            item["period_start"] = accounting_day.isoformat()
            item["period_end"] = (end - timedelta(days=1)).isoformat()
            if not summary_only:
                item["items"] = [{"recognized_on": item["period_end"], **entry} for entry in item.get("items", [])]
        if summary_only:
            item["detail_required"] = True
            item["pending_order_count"] = len(item.get("pending_orders", []))
            for key in ("order_ids", "orders", "pending_orders", "items", "payments"):
                item.pop(key, None)
    personal = viewer is not None and not viewer.has(PERM_PAYROLL_READ_ALL)
    return {
        "month": period.key, "period_start": start.isoformat(), "accounting_start": accounting_day.isoformat(),
        "batch_confirmed": batch_confirmed,
        "period_end": (end - timedelta(days=1)).isoformat(), "items": items,
        "unidentified_pending_orders": [] if personal else shares.unidentified,
    }
