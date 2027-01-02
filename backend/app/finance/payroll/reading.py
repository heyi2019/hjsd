"""按期次和员工组装工资草稿、锁定明细与摘要。"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import and_, func, select, true
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.shared.business_period import FIRST_PAYROLL_KEY, accounting_start
from app.core.security import PERM_PAYROLL_READ_ALL, CurrentUser
from app.domain.payroll import PayrollItem, PayrollProject, PayrollSettings, PayrollStatement
from app.domain.users import User

from .calculation import calculate_payroll, payroll_summary
from .commission_orders import PeriodShares, shares_by_period
from .payments import statement_payments
from .periods import CommissionPeriod, commission_period, first_payroll_gaps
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
    if employee_id is None:
        statements = select(PayrollStatement).where(PayrollStatement.month == period.start)
        current = {row.user_id: row for row in session.scalars(statements)}
    else:
        # 从员工侧左联，未创建工资单时仍能展示分润或上期结转。
        employee = session.execute(
            select(User.display_name, User.username, PayrollStatement)
            .select_from(User)
            .outerjoin(PayrollStatement, and_(PayrollStatement.user_id == User.id,
                                             PayrollStatement.month == period.start))
            .where(User.id == employee_id)
        ).one_or_none()
        names = {employee_id: employee.display_name or employee.username} if employee else {}
        current = {employee_id: employee.PayrollStatement} if employee and employee.PayrollStatement else {}
    return _assemble_period(session, period, current, employee_id=employee_id, viewer=viewer,
                            summary_only=summary_only, names=names)


def draft_for_settlement(session: Session, period: CommissionPeriod, employee_id: int,
                         statement: PayrollStatement | None) -> dict:
    """工资单已由发放或结算方加锁，保留未归属分润校验，不重复读取工资单。"""
    current = {employee_id: statement} if statement is not None else {}
    return _assemble_period(session, period, current, employee_id=employee_id, single_settlement=True)


def _early_draft_items(session, start, end, employee_id):
    """首期拆段后，同一核算区间可能包括旧键和分段键下的项目。"""
    day = func.coalesce(PayrollItem.recognized_on, PayrollStatement.month)
    query = select(PayrollStatement.user_id, PayrollItem).join(
        PayrollItem, PayrollItem.statement_id == PayrollStatement.id
    ).where(PayrollStatement.locked_at.is_(None), PayrollItem.deleted_at.is_(None),
            day >= start, day < end).order_by(PayrollItem.id)
    if employee_id is not None:
        query = query.where(PayrollStatement.user_id == employee_id)
    entries = defaultdict(list)
    for uid, item in session.execute(query):
        entries[uid].append(item)
    return entries


def _check_open_wages(session, period, periods, users):
    """按未核算区间合并分润和项目，同一张草稿中本次及以后的项目不抵往期扣款。"""
    net = defaultdict(Decimal)
    for start, shares in periods.items():
        if start < period.start:
            for uid, amount in shares.amounts.items():
                if uid in users:
                    net[start, uid] += amount
    day = func.coalesce(PayrollItem.recognized_on, PayrollStatement.month)
    drafts = select(PayrollStatement.user_id, day, PayrollItem.kind, PayrollItem.amount).join(
        PayrollItem, PayrollItem.statement_id == PayrollStatement.id
    ).where(PayrollStatement.locked_at.is_(None), PayrollStatement.user_id.in_(users),
            PayrollItem.deleted_at.is_(None), day < period.start)
    gaps = None
    first_end = period.calendar.base(FIRST_PAYROLL_KEY)[1]
    for uid, recognized, kind, amount in session.execute(drafts):
        key = period.calendar(recognized)[0]
        if recognized <= first_end:
            if gaps is None:
                gaps = first_payroll_gaps(session, period)
            key = next((start for start, end in gaps if start <= recognized <= end), key)
        net[key, uid] += amount if kind == "BONUS" else -amount
    for (start, _), amount in sorted(net.items()):
        if amount < 0:
            raise Validation(f"请先核算 {start.isoformat()} 起的往期负工资，再办理后期工资")


def _assemble_period(session: Session, period: CommissionPeriod, current: dict[int, PayrollStatement], *,
                     employee_id: int | None, viewer: CurrentUser | None = None, summary_only: bool = False,
                     names: dict[int, str] | None = None, selected_items: dict | None = None,
                     single_settlement: bool = False) -> dict:
    """读取与首次锁薪使用相同的核算过程；写入方传入已加行锁的工资单。"""
    start, end = period.start, period.end
    statement = current.get(employee_id) if employee_id is not None else None
    # 个人或单人明细只需已锁工资及其订单方向。全员和发放校验仍须识别未归属分润。
    periods = {}
    batch_confirmed = start in period.calendar.batches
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
                     if month >= starts[0]}
        batch = selected_items is not None
        periods = shares_by_period(session, starts, end, last_only=not batch, drafts_only=batch,
                                   last_locks=locks, batch_starts=frozenset(period.calendar.batches))
        shares = periods[start]
        prior = prior_carry(session, start, employee_id, latest=latest)
    accounting_day = start if selected_items is not None else accounting_start(session, start)
    locked_ids = [row.id for row in current.values() if row.locked_at]
    if selected_items is not None:
        entries_by_user = selected_items
    elif start <= FIRST_PAYROLL_KEY and not batch_confirmed:
        entries_by_user = _early_draft_items(session, accounting_day, end, employee_id)
        if single_settlement and any(
            statement is None or item.statement_id != statement.id
            for entries in entries_by_user.values() for item in entries
        ):
            raise Validation("项目跨工资单，请按核算日期统一核算全工作室工资")
    else:
        entries_by_user = defaultdict(list)
        owners = {row.id: uid for uid, row in current.items() if not row.locked_at}
        if owners:
            for item in session.scalars(select(PayrollItem).where(
                PayrollItem.statement_id.in_(list(owners)), PayrollItem.deleted_at.is_(None),
            ).order_by(PayrollItem.id)):
                entries_by_user[owners[item.statement_id]].append(item)
    paid_by_statement, vouchers = statement_payments(session, locked_ids, viewer, summary_only=summary_only)
    # 仅已锁工资单独立成行。草稿按实际来源判断，保留零分润、奖扣相抵和负数结转。
    locked_users = {uid for uid, statement in current.items() if statement.locked_at}
    user_ids = set(shares.amounts) | set(shares.pending) | locked_users | set(entries_by_user) | {
        uid for uid, amount in prior.items() if amount > 0
    }
    if selected_items is not None and user_ids:
        _check_open_wages(session, period, periods, user_ids)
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
        entries = entries_by_user.get(uid, [])
        bonus = sum((item.amount for item in entries if item.kind == "BONUS"), Decimal("0.00"))
        deduction = sum((item.amount for item in entries if item.kind == "DEDUCTION"), Decimal("0.00"))
        carry = prior.get(uid, Decimal("0"))
        profit = shares.amounts[uid]
        result = calculate_payroll(profit=profit, bonus=bonus, deduction=deduction,
                                   carry=carry)
        items.append({"user_id": uid, "user_name": name,
                      "period_start": accounting_day.isoformat(), "period_end": (end - timedelta(days=1)).isoformat(),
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
