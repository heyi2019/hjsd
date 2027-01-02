"""工资入口、摘要和工资单查询。"""
from datetime import date

from sqlalchemy import and_, select, true
from sqlalchemy.orm import Session

from app.core.security import PERM_PAYROLL_READ_ALL, CurrentUser
from app.domain.payroll import PayrollProject, PayrollSettings, PayrollStatement
from app.domain.users import User

from .calculation import payroll_summary
from .periods import CommissionPeriod, commission_period
from .assembly import assemble_period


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
    return assemble_period(session, period, current, employee_id=employee_id, viewer=viewer,
                            summary_only=summary_only, names=names)


def draft_for_settlement(session: Session, period: CommissionPeriod, employee_id: int,
                         statement: PayrollStatement | None) -> dict:
    """工资单已由发放或结算方加锁，保留未归属分润校验，不重复读取工资单。"""
    current = {employee_id: statement} if statement is not None else {}
    return assemble_period(session, period, current, employee_id=employee_id, single_settlement=True)
