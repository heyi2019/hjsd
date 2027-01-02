"""历史工资批量预检与登记，复用工资写入和审计，不生成发放流水。"""
from datetime import date, timedelta
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AppError, Validation
from app.core.money import ZERO, to_money
from app.core.security import CurrentUser
from app.core.write_revision import write_revision
from app.domain.foundation import AuditLog
from app.domain.payroll import PayrollItem, PayrollProject, PayrollStatement
from app.domain.users import User
from app.finance.shared.importing.history import PreviousImport, check_batch
from app.shared.audit import record_audit
from app.shared.team_scope import current_team
from ..calculation import PAYROLL_START_DATE
from app.finance.shared.importing.workbook import occurred_on
from .workbook import read_rows
from ..periods import locked_payroll_calendar, occupied_dates
from ..writes import add_item


SCOPE = "payroll-imports"


class PreviousPayroll(PreviousImport):
    bonus: Decimal
    deduction: Decimal


class ImportRow(BaseModel):
    row: int
    month: str
    recognized_on: date
    employee: str
    project: str
    kind: str
    amount: Decimal
    note: str | None


class ImportIssue(BaseModel):
    row: int
    message: str


class ImportPreview(BaseModel):
    rows: list[ImportRow]
    errors: list[ImportIssue]
    duplicate: PreviousPayroll | None = None


def _references(db: Session):
    # 历史工资允许选择离职员工，编号用于消除同名歧义。
    employees = {f"{item.employee_code} · {item.display_name}": item for item in db.scalars(select(User).order_by(User.id))}
    projects = {f"{item.id} · {item.name}": item for item in db.scalars(select(PayrollProject).where(PayrollProject.active.is_(True)).order_by(PayrollProject.id))}
    calendar = locked_payroll_calendar(db)
    periods = _month_starts(calendar.base)
    return periods, employees, projects, calendar, occupied_dates(db, calendar)


def _month_starts(bounds):
    periods = {}
    end = PAYROLL_START_DATE - timedelta(days=1)
    for _ in range(120):
        start, last = bounds(end)
        if last < PAYROLL_START_DATE:
            periods[start.isoformat()[:7]] = start
        end = start - timedelta(days=1)
    return periods


def _closed(day, occupied):
    return any(row["start"] <= day <= row["end"] for row in occupied)


def references(db: Session):
    """新模板只提供尚未核算的月份，旧模板保留月份解析以提示具体锁定原因。"""
    periods, employees, projects, _, occupied = _references(db)
    return {key: day for key, day in periods.items() if not _closed(day, occupied)}, employees, projects


def _signature(entries: list[dict]) -> str:
    return write_revision(SCOPE, sorted(
        write_revision(row["month"], row["user_id"], row["project_id"], row["amount"], row["note"])
        for row in entries
    ))


def _batch_signatures(db: Session, entries: list[dict], legacy_dates: dict) -> tuple[set[str], set[str]]:
    current = set()
    legacy = set()
    variants = [(entries, current)]
    if legacy_dates:
        variants.append(([{**row, "month": legacy_dates.get(row["row"], row["month"])}
                          for row in entries], legacy))
    blanks = sum(row["note"] is None for row in entries)
    for rows, signatures in variants:
        signatures.add(_signature(rows))
        if blanks:
            signatures.add(_signature([{**row, "note": row["note"] or ""} for row in rows]))
    if blanks < 2:
        return current, legacy

    # 旧批次可能混用空串和 NULL。按审计明细还原，避免枚举 2 的行数次方种组合。
    days = {date.fromisoformat(row["month"]) for rows, _ in variants for row in rows}
    candidates = db.execute(
        select(PayrollItem.id, PayrollItem.recognized_on, PayrollStatement.user_id,
               PayrollItem.project_id, PayrollItem.amount, PayrollItem.note)
        .join(PayrollStatement, PayrollStatement.id == PayrollItem.statement_id)
        .where(PayrollItem.recognized_on.in_(days),
               PayrollItem.project_id.in_({row["project_id"] for row in entries}),
               PayrollStatement.user_id.in_({row["user_id"] for row in entries}))
    )
    items = {item.id: dict(month=item.recognized_on.isoformat(), user_id=item.user_id,
                           project_id=item.project_id, amount=item.amount, note=item.note)
             for item in candidates}
    if not any(item["note"] == "" for item in items.values()):
        return current, legacy
    version = AuditLog.after_json["signature_version"].as_integer()
    batches = db.execute(select(AuditLog.entity_id, AuditLog.after_json["item_ids"]).where(
        AuditLog.team_id == current_team(db), AuditLog.entity_type == "payroll_import",
        AuditLog.after_json["count"].as_integer() == len(entries),
        version.is_(None) | (version == 2),
    ))
    for original, keys in batches:
        rows = [items[key] for key in (keys or []) if key in items]
        if len(rows) != len(entries) or not any(row["note"] == "" for row in rows):
            continue
        if _signature(rows) != original:
            continue
        normalized = _signature([{**row, "note": row["note"] or None} for row in rows])
        for _, signatures in variants:
            if normalized in signatures:
                signatures.add(original)
    return current, legacy


def prepare_import(db: Session, user: CurrentUser, content: bytes, *, for_update: bool = False):
    periods, employees, projects, calendar, occupied = _references(db)
    result = ImportPreview(rows=[], errors=[])
    entries = []
    # 旧版按拆段日历解释年月。仅查重时重建旧签名，不更改实际核算日或明确填写的日期。
    legacy_months = _month_starts(calendar) if calendar.batches else {}
    legacy_dates = {}
    for number, cells in read_rows(content):
        try:
            value = str(cells[0]).strip()
            day = periods[value] if value in periods else occurred_on(cells[0])
            month = day.isoformat()
            if value in periods and legacy_months.get(value, day) != day:
                legacy_dates[number] = legacy_months[value].isoformat()
            if _closed(day, occupied):
                raise Validation(f"{month} 所属日期已核算，不可导入")
            start, last = calendar(day)
            if start != day:
                raise Validation("请选择有效的工资月份起始日期")
            if last >= PAYROLL_START_DATE:
                raise Validation("只允许导入历史月份，请在工资发放页登记当前月份")
            employee = employees.get(str(cells[1]).strip())
            project = projects.get(str(cells[2]).strip())
            if employee is None:
                raise Validation("员工不存在，请从模板下拉选择")
            if project is None:
                raise Validation("工资项目不存在或已停用")
            try:
                amount = to_money(cells[3])
                if amount <= 0 or amount >= Decimal("10000000000000000") or amount != Decimal(str(cells[3])):
                    raise ValueError("金额必须大于零、最多两位小数且不超出允许范围")
            except (ValueError, ArithmeticError) as exc:
                raise Validation(str(exc)) from exc
            note = (str(cells[4]).strip() or None) if cells[4] is not None else None
            result.rows.append(ImportRow(row=number, month=month[:7], recognized_on=day,
                                         employee=str(cells[1]).strip(), project=str(cells[2]).strip(), kind=project.kind, amount=amount, note=note))
            entries.append(dict(row=number, month=month, user_id=employee.id, project_id=project.id, amount=amount, note=note))
        except AppError as exc:
            result.errors.append(ImportIssue(row=number, message=exc.message))
    if entries and not result.errors:
        current, legacy = _batch_signatures(db, entries, legacy_dates)
        previous = check_batch(db, user, content, scope=SCOPE, entity_type="payroll_import",
                               signature=_signature(entries), count=len(entries), for_update=for_update,
                               aliases=current, legacy_signatures=legacy)
        if previous:
            kinds = {project.id: project.kind for project in projects.values()}
            totals = {"BONUS": ZERO, "DEDUCTION": ZERO}
            for entry in entries:
                totals[kinds[entry["project_id"]]] += entry["amount"]
            result.duplicate = PreviousPayroll(**previous.model_dump(), reference=previous.reference,
                                               bonus=totals["BONUS"], deduction=totals["DEDUCTION"])
    return result, entries


def write_import(db: Session, user: CurrentUser, content: bytes) -> int:
    preview, entries = prepare_import(db, user, content, for_update=True)
    if preview.errors:
        first = preview.errors[0]
        raise Validation(f"第 {first.row} 行：{first.message}。整批未导入。")
    item_ids = []
    for entry in sorted(entries, key=lambda item: (item["user_id"], item["month"])):
        number = entry.pop("row")
        try:
            item_ids.append(add_item(db, **entry, actor=user.username).id)
        except AppError as exc:
            raise Validation(f"第 {number} 行：{exc.message}。整批未导入。") from exc
    record_audit(
        db, action="PAYROLL_IMPORT", entity_type="payroll_import", entity_id=_signature(entries),
        actor=user.username, reason="已核实为另一批工资，确认再次导入" if preview.duplicate else None,
        after={"count": len(entries), "item_ids": item_ids, "signature_version": 3,
               "previous_import": preview.duplicate.reference if preview.duplicate else None},
    )
    return len(entries)
