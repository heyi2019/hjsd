"""工资发放接口。"""
from datetime import date

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.security import PERM_PAYROLL_READ_ALL, PERM_PAYROLL_CONFIRM, PERM_PAYROLL_MANAGE, PERM_PAYROLL_PAY, PERM_PAYROLL_READ, CurrentUser
from app.domain.foundation import IdempotencyRecord
from app.domain.payroll import PayrollItem, PayrollPayment, PayrollProject, PayrollSettings, PayrollStatement
from app.domain.trade_models.cashflow import Cashflow
from app.settings.auth.session import require_permissions
from app.shared.orders.profit_allocation import allocation_dates
from app.shared.idempotency import confirmed_response, complete_idempotency, reserve_idempotency

from .batches import calculate_batch, occupied_dates
from .periods import commission_period_for_day, payroll_period, period_day
from .reading import payroll_entry, payroll_overview, period_commissions
from .schemas import (
    BatchIn, BatchOut, BatchPreviewOut, BatchRangeOut, ItemIn, ItemOut, PaymentIn, PaymentOut, PayrollMonthOut, PayrollRowOut, PeriodOut,
    ProjectEdit, ProjectIn, ProjectOut, SettingsIn, SettingsOut, SettlementIn,
)
from .writes import add_item, delete_item, pay, save_payday, settle_nonpositive
from .writes_projects import create_project, update_project

router = APIRouter(tags=["工资发放"])
payroll_read = require_permissions(PERM_PAYROLL_READ)
payroll_manage = require_permissions(PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_MANAGE)
payroll_confirm = require_permissions(PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_CONFIRM)
payroll_pay = require_permissions(PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_PAY)


def _prepare_salary_read(db: Session) -> None:
    # 工资分润候选查询的 LLVM 编译成本高于实际执行。仅本次读取事务生效，
    # 保留期次锁之后按 READ COMMITTED 读取最新日历的语义。
    db.connection().exec_driver_sql("SET LOCAL jit = off")


@router.get("/payroll/period", response_model=PeriodOut, response_model_exclude_unset=True)
def get_payroll_period(on: date | None = None, previous: bool = False, include_resources: bool = False,
                       db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    day = on or date.today()
    if not include_resources:
        start, end = payroll_period(db, day, previous=previous)
        return {"start": start.isoformat(), "end": end.isoformat()}
    _prepare_salary_read(db)
    period = commission_period_for_day(db, day, previous=previous)
    return payroll_entry(db, period, _user)


@router.get("/payroll/periods/{month}", response_model=PayrollMonthOut)
def get_payroll_month(month: str, summary_only: bool = False,
                      db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    _prepare_salary_read(db)
    return payroll_overview(db, month, summary_only=summary_only, viewer=_user)


@router.get("/payroll/periods/{month}/employees/{employee_id}", response_model=PayrollRowOut)
def get_payroll_employee(month: str, employee_id: int, db: Session = Depends(get_db),
                         _user: CurrentUser = payroll_read):
    if employee_id != _user.id and not _user.has(PERM_PAYROLL_READ_ALL):
        raise NotFound("本月工资明细不存在")
    _prepare_salary_read(db)
    rows = period_commissions(db, month, employee_id=employee_id, viewer=_user)["items"]
    if not rows:
        raise NotFound("本月工资明细不存在")
    return _with_order_dates(db, rows[0])


def _with_order_dates(db: Session, row: dict) -> dict:
    dates = allocation_dates(db, (order["order_id"] for order in row["orders"]))
    for order in row["orders"]:
        if day := dates.get(order["order_id"]):
            order["recognized_on"] = day.isoformat()
    return row


@router.get("/payroll/settings", response_model=SettingsOut)
def get_payroll_settings(db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    settings = db.get(PayrollSettings, 1)
    return {"payday": settings.payday if settings else None}


@router.put("/payroll/settings", response_model=SettingsOut)
def set_payroll_settings(payload: SettingsIn, db: Session = Depends(get_db), user: CurrentUser = payroll_manage):
    return {"payday": save_payday(db, payday=payload.payday, actor=user.username)}


@router.post("/payroll/projects", status_code=201, response_model=ProjectOut, response_model_exclude_unset=True)
def add_project(payload: ProjectIn, db: Session = Depends(get_db), user: CurrentUser = payroll_manage):
    project = create_project(db, **payload.model_dump(), actor=user.username)
    return {"id": project.id, "name": project.name, "kind": project.kind}


@router.get("/payroll/projects", response_model=list[ProjectOut])
def list_projects(db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    return [{"id": item.id, "name": item.name, "kind": item.kind, "active": item.active}
            for item in db.scalars(select(PayrollProject).order_by(PayrollProject.id))]


@router.patch("/payroll/projects/{project_id}", response_model=ProjectOut)
def edit_project(project_id: int, payload: ProjectEdit, db: Session = Depends(get_db),
                 user: CurrentUser = payroll_manage):
    item = update_project(db, project_id=project_id, **payload.model_dump(), actor=user.username)
    return {"id": item.id, "name": item.name, "kind": item.kind, "active": item.active}


@router.delete("/payroll/items/{item_id}", status_code=204)
def remove_item(item_id: int, db: Session = Depends(get_db), user: CurrentUser = payroll_manage):
    delete_item(db, item_id=item_id, actor=user.username)


def _request_scope(db: Session, action: str, month: str, employee_id: int, actor_id: int, key: str) -> str:
    """新请求统一使用自然日期，旧版紧凑日期和 ISO 周日期回执仍按原键回放。"""
    day = period_day(month)
    year, week, weekday = day.isocalendar()
    week_key = f"{year:04d}-W{week:02d}"
    dates = [day.isoformat(), f"{week_key}-{weekday}"]
    if weekday == 1:
        dates.append(week_key)
    dates.extend([value.replace("-", "") for value in dates])
    scopes = [f"{action}/{value}/{employee_id}" for value in dates]
    saved = db.scalars(select(IdempotencyRecord.scope).where(
        IdempotencyRecord.user_id == actor_id, IdempotencyRecord.key == key,
        IdempotencyRecord.scope.in_(scopes),
    )).all()
    if len(saved) > 1:
        raise Conflict("同一工资月份存在多份请求回执，请先核对工资明细")
    return saved[0] if saved else scopes[0]


@router.post("/payroll/periods/{month}/employees/{user_id}/items", status_code=201, response_model=ItemOut)
def add_payroll_item(month: str, user_id: int, payload: ItemIn,
                     idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
                     db: Session = Depends(get_db), user: CurrentUser = payroll_manage):
    if idempotency_key is None:
        raise Validation("登记工资项目需要请求标识，请刷新页面后重试")
    scope = _request_scope(db, "payroll-item", month, user_id, user.id, idempotency_key)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=scope, key=idempotency_key, payload=payload)
    if replay is not None:
        existing = db.get(PayrollItem, replay["id"], populate_existing=True)
        if existing is None or existing.deleted_at is not None:
            raise Conflict("工资项目已删除，请重新登记", code=ErrorCode.VERSION_CONFLICT)
        return ItemOut.model_validate(replay)
    item = add_item(db, month=month, user_id=user_id, **payload.model_dump(), actor=user.username)
    result = ItemOut(id=item.id)
    complete_idempotency(record, result)
    return result


@router.post("/payroll/periods/{month}/employees/{user_id}/settle", response_model=PayrollRowOut)
def settle_payroll(month: str, user_id: int, db: Session = Depends(get_db),
                   user: CurrentUser = payroll_confirm, payload: SettlementIn | None = None):
    # 旧版单人结算仅允许全工作室只有这一位待结算员工的情形。
    view = period_commissions(db, month)
    if date.fromisoformat(view["period_end"]) >= date.today() or any(
        row["user_id"] != user_id for row in view["items"]
    ):
        raise Validation("请按已结束的日期范围统一核算全工作室工资")
    row = settle_nonpositive(db, month=month, user_id=user_id, actor=user.username,
                             expected_revision=payload.expected_revision if payload else None)
    return _with_order_dates(db, row)


@router.post("/payroll/periods/{month}/employees/{user_id}/payments", status_code=201, response_model=PaymentOut)
def pay_salary(month: str, user_id: int, payload: PaymentIn,
               idempotency_key: str = Header(alias="Idempotency-Key"),
               db: Session = Depends(get_db), user: CurrentUser = payroll_pay):
    scope = _request_scope(db, "payroll", month, user_id, user.id, idempotency_key)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=scope,
                                         key=idempotency_key, payload=payload)
    if replay is not None:
        return _visible_payment(db, replay, user)
    locked = db.scalar(select(PayrollStatement.id).where(
        PayrollStatement.month == period_day(month), PayrollStatement.user_id == user_id,
        PayrollStatement.locked_at.is_not(None)))
    if locked is None:
        raise Validation("请先统一核算全工作室工资，再登记发放")
    result = PaymentOut(**pay(db, month=month, user_id=user_id, **payload.model_dump(),
                              actor=user.username, user=user))
    complete_idempotency(record, result)
    return result


def _visible_payment(db: Session, replay: dict, user: CurrentUser) -> PaymentOut:
    payment = db.get(PayrollPayment, replay["id"], populate_existing=True)
    flow = db.get(Cashflow, replay["cashflow_id"], populate_existing=True)
    if payment is None or flow is None or not user.can_see_pool(flow.pool_id):
        raise NotFound("工资发放记录不存在")
    if payment.voided_at is not None:
        raise Conflict("工资发放记录已撤销，请重新登记", code=ErrorCode.VERSION_CONFLICT)
    return PaymentOut.model_validate(replay)


@router.post("/payroll/periods/{month}/employees/{user_id}/payments/confirmation", response_model=PaymentOut | None)
def confirm_salary(month: str, user_id: int, payload: PaymentIn,
                   idempotency_key: str = Header(alias="Idempotency-Key"),
                   db: Session = Depends(get_db), user: CurrentUser = payroll_pay):
    scope = _request_scope(db, "payroll", month, user_id, user.id, idempotency_key)
    replay = confirmed_response(db, user_id=user.id, scope=scope,
                                key=idempotency_key, payload=payload)
    return _visible_payment(db, replay, user) if replay else None


@router.get("/payroll/batches", response_model=list[BatchOut])
def payroll_batches(db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    return occupied_dates(db)


@router.get("/payroll/batches/preview", response_model=BatchPreviewOut)
def preview_batch(start: date, end: date, db: Session = Depends(get_db), _user: CurrentUser = payroll_confirm):
    _prepare_salary_read(db)
    return calculate_batch(db, start, end)


@router.post("/payroll/batches", response_model=BatchRangeOut)
def confirm_batch(payload: BatchIn, db: Session = Depends(get_db), user: CurrentUser = payroll_confirm):
    _prepare_salary_read(db)
    result = calculate_batch(db, payload.start, payload.end, actor=user.username, revision=payload.revision)
    return {"start": result["start"], "end": result["end"]}
