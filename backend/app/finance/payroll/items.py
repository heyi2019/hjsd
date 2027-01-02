"""工资奖扣登记与删除。"""
from decimal import Decimal
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.core.time import now_second
from app.domain.payroll import PayrollItem, PayrollProject, PayrollStatement
from app.shared.business_period import FIRST_PAYROLL_KEY, accounting_start
from app.shared.audit import record_audit

from .periods import lock_employee_period, occupied_dates


def delete_item(db: Session, *, item_id: int, actor: str) -> None:
    item = db.get(PayrollItem, item_id)
    if item is None or item.deleted_at is not None:
        raise NotFound("工资项目明细不存在")
    statement = db.get(PayrollStatement, item.statement_id)
    if statement is None:
        raise NotFound("工资单不存在")
    # 历史单人结算可能封存了其他员工的草稿。只允许删除仍未锁定的原项目。
    lock_employee_period(db, statement.user_id, statement.month.isoformat(), allow_closed_period=True)
    statement = db.get(PayrollStatement, item.statement_id, with_for_update=True, populate_existing=True)
    item = db.get(PayrollItem, item_id, with_for_update=True, populate_existing=True)
    if statement is None or statement.locked_at:
        raise Validation("所选日期已统一核算，不能修改工资")
    if item is None or item.deleted_at is not None:
        raise NotFound("工资项目明细不存在")
    # 等待核算锁期间，项目可能已从原草稿迁入另一张工资单，旧单的锁定状态不再适用。
    if item.statement_id != statement.id:
        raise Validation("工资项目归属已变更，请刷新后重试")
    item.deleted_at, item.updated_by = now_second(), actor
    record_audit(db, action="PAYROLL_ITEM_DELETE", entity_type="payroll_item", entity_id=item.id,
                 actor=actor, before={"amount": str(item.amount), "name": item.project_name, "note": item.note})


def add_item(db: Session, *, month: str, user_id: int, project_id: int, amount: Decimal,
             note: str | None, actor: str, recognized_on: date | None = None) -> PayrollItem:
    period = lock_employee_period(db, user_id, month)
    start = period.start
    recognized_on = recognized_on or start
    if recognized_on < FIRST_PAYROLL_KEY and any(
        row["start"] <= recognized_on <= row["end"] for row in occupied_dates(db, period.calendar)
    ):
        raise Validation("所选日期已核算，不能修改工资")
    if not accounting_start(db, start) <= recognized_on < period.end:
        raise Validation("核算日期必须在所选工资的核算周期内")
    statement = db.scalar(select(PayrollStatement).where(PayrollStatement.month == start,
                                                         PayrollStatement.user_id == user_id).with_for_update().execution_options(populate_existing=True))
    if statement and statement.locked_at:
        raise Validation("工资已锁定，不可更改")
    project = db.get(PayrollProject, project_id)
    if project is None or not project.active:
        raise Validation("工资项目不存在或已停用")
    money = to_money(amount)
    if money <= 0:
        raise Validation("金额必须大于零")
    if statement is None:
        statement = PayrollStatement(month=start, user_id=user_id, created_by=actor, updated_by=actor)
        db.add(statement)
        db.flush()
    item = PayrollItem(recognized_on=recognized_on, statement_id=statement.id, project_id=project.id, project_name=project.name,
                       kind=project.kind, amount=money, note=note, created_by=actor, updated_by=actor)
    db.add(item)
    db.flush()
    record_audit(db, action="PAYROLL_ITEM_CREATE", entity_type="payroll_item", entity_id=item.id,
                 actor=actor, after={"recognized_on": recognized_on.isoformat(), "statement_id": statement.id, "kind": item.kind, "amount": str(money), "note": note})
    return item
