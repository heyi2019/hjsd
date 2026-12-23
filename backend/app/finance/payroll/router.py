"""工资发放接口。"""
from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session
from datetime import date, timedelta
from decimal import Decimal
from pydantic import BaseModel, ConfigDict, Field

from app.shared.forms.payment_proof import PaymentProofInput
from app.core.database import get_db
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.security import PERM_PAYROLL_READ_ALL, PERM_PAYROLL_CONFIRM, PERM_PAYROLL_MANAGE, PERM_PAYROLL_PAY, PERM_PAYROLL_READ, CurrentUser
from app.settings.auth.session import require_permissions
from app.shared.idempotency import confirmed_response, complete_idempotency, reserve_idempotency

from .reading import payroll_overview, period_commissions
from .periods import payroll_period
from .writes_projects import create_project, update_project
from .writes import add_item, delete_item, pay, settle_nonpositive
from app.domain.payroll import PayrollItem, PayrollPayment, PayrollProject, PayrollSettings
from app.domain.trade_models.cashflow import Cashflow
from app.shared.audit import record_audit
from sqlalchemy import select

router = APIRouter(tags=["工资发放"])
payroll_read = require_permissions(PERM_PAYROLL_READ)
payroll_manage = require_permissions(PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_MANAGE)
payroll_confirm = require_permissions(PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_CONFIRM)
payroll_pay = require_permissions(PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_PAYROLL_PAY)


class ProjectIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    kind: str


class ItemIn(BaseModel):
    project_id: int
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    note: str | None = None


class ItemOut(BaseModel):
    id: int


class ProjectEdit(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    active: bool


class SettlementIn(BaseModel):
    expected_revision: str | None = None


class PaymentIn(SettlementIn, PaymentProofInput):
    pool_id: int
    occurred_on: date
    amount: Decimal = Field(gt=0, max_digits=18, decimal_places=2)
    note: str | None = None


class PaymentOut(BaseModel):
    id: int
    cashflow_id: int
    remaining: str


class SettingsIn(BaseModel):
    payday: int = Field(ge=1, le=31)


class PeriodOut(BaseModel):
    start: str
    end: str


class SettingsOut(BaseModel):
    payday: int | None


class ProjectOut(BaseModel):
    id: int
    name: str
    kind: str
    active: bool | None = None


class PayrollRowOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    user_id: int
    user_name: str
    result: str
    payable: str


class PayrollSummaryOut(BaseModel):
    payable: Decimal
    paid: Decimal
    remaining: Decimal
    payday: int | None
    is_historical: bool
    payment_due: bool


class PayrollMonthOut(BaseModel):
    month: str
    period_start: str
    period_end: str
    summary: PayrollSummaryOut
    items: list[PayrollRowOut]
    unidentified_pending_orders: list[dict]


@router.get("/payroll/period", response_model=PeriodOut)
def get_payroll_period(on: date | None = None, previous: bool = False,
                       db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    start, end = payroll_period(db, on or date.today())
    if previous:
        start, end = payroll_period(db, start - timedelta(days=1))
    return {"start": start.isoformat(), "end": end.isoformat()}


@router.get("/payroll/periods/{month}", response_model=PayrollMonthOut)
def get_payroll_month(month: str, summary_only: bool = False,
                      db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    return payroll_overview(db, month, summary_only=summary_only, viewer=_user)


@router.get("/payroll/periods/{month}/employees/{employee_id}", response_model=PayrollRowOut)
def get_payroll_employee(month: str, employee_id: int, db: Session = Depends(get_db),
                         _user: CurrentUser = payroll_read):
    if employee_id != _user.id and not _user.has(PERM_PAYROLL_READ_ALL):
        raise NotFound("本期工资明细不存在")
    rows = period_commissions(db, month, employee_id=employee_id, viewer=_user)["items"]
    if not rows:
        raise NotFound("本期工资明细不存在")
    return rows[0]


@router.get("/payroll/settings", response_model=SettingsOut)
def get_payroll_settings(db: Session = Depends(get_db), _user: CurrentUser = payroll_read):
    settings = db.get(PayrollSettings, 1)
    return {"payday": settings.payday if settings else None}


@router.put("/payroll/settings", response_model=SettingsOut)
def set_payroll_settings(payload: SettingsIn, db: Session = Depends(get_db), user: CurrentUser = payroll_manage):
    settings = db.get(PayrollSettings, 1, with_for_update=True)
    before = {"payday": settings.payday} if settings else None
    if settings is None:
        settings = PayrollSettings(id=1, payday=payload.payday, created_by=user.username, updated_by=user.username)
        db.add(settings)
    else:
        settings.payday, settings.updated_by = payload.payday, user.username
    record_audit(db, action="PAYROLL_SETTINGS_UPDATE", entity_type="payroll_settings", entity_id=1,
                 actor=user.username, before=before, after={"payday": payload.payday})
    return {"payday": payload.payday}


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


@router.post("/payroll/periods/{month}/employees/{user_id}/items", status_code=201, response_model=ItemOut)
def add_payroll_item(month: str, user_id: int, payload: ItemIn,
                     idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
                     db: Session = Depends(get_db), user: CurrentUser = payroll_manage):
    if idempotency_key is None:
        raise Validation("登记工资项目需要请求标识，请刷新页面后重试")
    record = None
    if idempotency_key is not None:
        record, replay = reserve_idempotency(db, user_id=user.id, scope=f"payroll-item/{month}/{user_id}",
                                             key=idempotency_key, payload=payload)
        if replay is not None:
            existing = db.get(PayrollItem, replay["id"], populate_existing=True)
            if existing is None or existing.deleted_at is not None:
                raise Conflict("工资项目已删除，请重新登记", code=ErrorCode.VERSION_CONFLICT)
            return ItemOut.model_validate(replay)
    item = add_item(db, month=month, user_id=user_id, **payload.model_dump(), actor=user.username)
    result = ItemOut(id=item.id)
    if record is not None:
        complete_idempotency(record, result)
    return result


@router.post("/payroll/periods/{month}/employees/{user_id}/settle", response_model=PayrollRowOut)
def settle_payroll(month: str, user_id: int, db: Session = Depends(get_db),
                   user: CurrentUser = payroll_confirm, payload: SettlementIn | None = None):
    return settle_nonpositive(db, month=month, user_id=user_id, actor=user.username,
                              expected_revision=payload.expected_revision if payload else None)


@router.post("/payroll/periods/{month}/employees/{user_id}/payments", status_code=201, response_model=PaymentOut)
def pay_salary(month: str, user_id: int, payload: PaymentIn,
               idempotency_key: str = Header(alias="Idempotency-Key"),
               db: Session = Depends(get_db), user: CurrentUser = payroll_pay):
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"payroll/{month}/{user_id}",
                                         key=idempotency_key, payload=payload)
    if replay is not None:
        return _visible_payment(db, replay, user)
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
    replay = confirmed_response(db, user_id=user.id, scope=f"payroll/{month}/{user_id}",
                                key=idempotency_key, payload=payload)
    return _visible_payment(db, replay, user) if replay else None
