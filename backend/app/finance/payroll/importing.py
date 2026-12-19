"""历史工资批量预检与登记，复用工资写入和审计，不生成发放流水。"""
from datetime import timedelta
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError, Validation
from app.core.money import to_money
from app.domain.payroll import PayrollProject, PayrollStatement
from app.domain.users import User
from .calculation import PAYROLL_START_DATE
from .import_workbook import occurred_on, read_rows
from .periods import payroll_period, period_bounds
from .writes import add_item


class ImportRow(BaseModel):
    row: int
    month: str
    employee: str
    project: str
    amount: Decimal
    note: str | None


class ImportIssue(BaseModel):
    row: int
    message: str


class ImportPreview(BaseModel):
    rows: list[ImportRow]
    errors: list[ImportIssue]


def references(db: Session):
    # 历史工资允许选择离职员工，编号用于消除同名歧义。
    employees = {f"{item.employee_code} · {item.display_name}": item for item in db.scalars(select(User).order_by(User.id))}
    projects = {f"{item.id} · {item.name}": item for item in db.scalars(select(PayrollProject).where(PayrollProject.active.is_(True)).order_by(PayrollProject.id))}
    periods = []
    end = PAYROLL_START_DATE - timedelta(days=1)
    for _ in range(120):
        start, last = payroll_period(db, end)
        if last < PAYROLL_START_DATE:
            periods.append(start.isoformat())
        end = start - timedelta(days=1)
    return periods, employees, projects


def prepare_import(db: Session, content: bytes):
    _, employees, projects = references(db)
    result = ImportPreview(rows=[], errors=[])
    entries = []
    for number, cells in read_rows(content):
        try:
            day = occurred_on(cells[0])
            month = day.isoformat()
            _, end = period_bounds(db, month)
            if end > PAYROLL_START_DATE:
                raise Validation("只允许导入历史工资期次，请在工资发放页登记当前期次")
            employee = employees.get(str(cells[1]).strip())
            project = projects.get(str(cells[2]).strip())
            if employee is None:
                raise Validation("员工不存在，请从模板下拉选择")
            if project is None:
                raise Validation("工资项目不存在或已停用")
            statement = db.scalar(select(PayrollStatement).where(PayrollStatement.month == day, PayrollStatement.user_id == employee.id))
            if statement and statement.locked_at:
                raise Validation("工资已锁定，不可导入")
            try:
                amount = to_money(cells[3])
                if amount <= 0 or amount >= Decimal("10000000000000000") or amount != Decimal(str(cells[3])):
                    raise ValueError("金额必须大于零、最多两位小数且不超出允许范围")
            except (ValueError, ArithmeticError) as exc:
                raise Validation(str(exc)) from exc
            note = str(cells[4]).strip() if cells[4] is not None else None
            result.rows.append(ImportRow(row=number, month=month, employee=str(cells[1]).strip(), project=str(cells[2]).strip(), amount=amount, note=note))
            entries.append(dict(row=number, month=month, user_id=employee.id, project_id=project.id, amount=amount, note=note))
        except AppError as exc:
            result.errors.append(ImportIssue(row=number, message=exc.message))
    return result, entries


def write_import(db: Session, content: bytes, *, actor: str) -> int:
    preview, entries = prepare_import(db, content)
    if preview.errors:
        first = preview.errors[0]
        raise Validation(f"第 {first.row} 行：{first.message}。整批未导入。")
    for entry in sorted(entries, key=lambda item: (item["user_id"], item["month"])):
        number = entry.pop("row")
        try:
            add_item(db, **entry, actor=actor)
        except AppError as exc:
            raise Validation(f"第 {number} 行：{exc.message}。整批未导入。") from exc
    return len(entries)
