"""需求人工跟进。追加记录与下次跟进日期共享一次事务。"""
from datetime import date
from fastapi import APIRouter, Depends, Header
from pydantic import ConfigDict, Field, computed_field
from sqlalchemy import String, case, cast, func, literal, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, aliased

from app.core.database import get_db
from app.core.errors import Conflict, PermissionDenied
from app.core.schemas import RequestModel
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.customers.profiles.customer_ops.queries import get_customer
from app.core.write_revision import check_revision
from app.domain.foundation import AuditLog
from app.domain.parties import CustomerLead
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.idempotency import reserve_idempotency
from app.shared.scope import owner_scope_filter
from app.shared.user_identity import actor_display_names
from .lead_schemas import LeadFollowupOut, LeadOut
from .lead_output import _lead_output
from .leads_queries import get_lead

router = APIRouter()
ACTION = "LEAD_FOLLOWUP"


class LeadFollowupInput(RequestModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    note: str = Field(min_length=1, max_length=2000, pattern=r"^[^\x00]+$")
    next_followup_date: date | None = None
    expected_revision: str


    @computed_field
    @property
    def changes_date(self) -> bool:
        return "next_followup_date" in self.model_fields_set


def _records():
    return select(AuditLog).where(AuditLog.entity_type == "lead_followup", AuditLog.action == ACTION)


def followup_output(row):
    return {"id": row.id, "lead_id": int(row.entity_id), "created_by": row.after_json["employee"],
            "created_at": row.occurred_at.isoformat(), "note": row.after_json["note"],
            "next_followup_date": row.after_json["next_followup_date"]}


def _followup_customer_id():
    """新记录只认登记快照。旧记录取最近一次客户写入，缺失时再取下一次变更前值。"""
    change = aliased(AuditLog)
    before = cast(change.before_json, JSONB)
    after = cast(change.after_json, JSONB)
    changes = (
        change.entity_type == "lead", change.entity_id == CustomerLead.lead_no,
        change.action.in_(["LEAD_CREATE", "LEAD_UPDATE", "LEAD_CONVERT"]),
        before.has_key("customer_id") | after.has_key("customer_id") | after.has_key("filled_customer_id"),
    )
    # 0 区分「已知为空或变更前值缺失」和「从未变更」，前者仅留在原需求时间线。
    previous = select(func.coalesce(after["customer_id"].as_integer(), after["filled_customer_id"].as_integer(), 0)).where(
        *changes, change.id < AuditLog.id,
    ).correlate(CustomerLead, AuditLog).order_by(change.id.desc()).limit(1).scalar_subquery()
    following = select(func.coalesce(before["customer_id"].as_integer(), 0)).where(
        *changes, change.id > AuditLog.id,
    ).correlate(CustomerLead, AuditLog).order_by(change.id).limit(1).scalar_subquery()
    snapshot = cast(AuditLog.after_json, JSONB)
    return case((snapshot.has_key("customer_id"), snapshot["customer_id"].as_integer()),
                else_=func.coalesce(previous, following, CustomerLead.customer_id))


def customer_followup_query(db, customer_ids, user):
    stmt = _records().join(CustomerLead, cast(CustomerLead.id, String) == AuditLog.entity_id)
    scope = owner_scope_filter(CustomerLead.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    keys = stmt.with_only_columns(AuditLog.id.label("id"), AuditLog.occurred_at.label("at"),
                                  literal(1).label("is_lead"), _followup_customer_id().label("source_id"),
                                  maintain_column_froms=True).subquery()
    return select(keys).where(keys.c.source_id.in_(customer_ids))


@router.get("/leads/{lead_id}/followups", response_model=list[LeadFollowupOut], response_model_exclude_unset=True)
def history(lead_id: int, customer_id: int | None = None, db: Session = Depends(get_db),
            user: CurrentUser = require_permissions("lead.read")):
    get_lead(db, lead_id, user)
    stmt = _records().where(AuditLog.entity_id == str(lead_id))
    if customer_id is not None:
        if not user.has(PERM_CUSTOMER_READ):
            raise PermissionDenied("缺少客户查看权限")
        get_customer(db, customer_id, user)
        stmt = stmt.join(CustomerLead, cast(CustomerLead.id, String) == AuditLog.entity_id).where(
            _followup_customer_id() == customer_id)
    return [followup_output(row) for row in db.scalars(stmt.order_by(AuditLog.occurred_at.desc(), AuditLog.id.desc()))]


@router.post("/leads/{lead_id}/followups", status_code=201, response_model=LeadFollowupOut, response_model_exclude_unset=True)
def add_followup(lead_id: int, payload: LeadFollowupInput, db: Session = Depends(get_db),
                 user: CurrentUser = require_permissions("lead.update"),
                 key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128)):
    lead = get_lead(db, lead_id, user, for_update=True)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"lead/followup/{lead_id}", key=key, payload=payload)
    if replay is not None:
        return replay
    if lead.status != "OPEN":
        raise Conflict("该需求已结束，请刷新列表")
    check_revision(payload.expected_revision, _lead_output(db, lead).revision, "需求资料")
    previous = lead.next_followup_date
    if payload.changes_date:
        lead.next_followup_date = payload.next_followup_date
    lead.updated_by = user.username
    employee = actor_display_names(db, [user.username]).get(user.username) or user.username
    row = record_audit(db, action=ACTION, entity_type="lead_followup", entity_id=lead.id, actor=user.username,
                       before={"next_followup_date": previous.isoformat() if previous else None},
                       after={"customer_id": lead.customer_id, "note": payload.note, "employee": employee, "user_id": user.id,
                              "next_followup_date": lead.next_followup_date.isoformat() if lead.next_followup_date else None})
    record.response = followup_output(row)
    return record.response


class LeadScheduleInput(RequestModel):
    next_followup_date: date
    expected_revision: str


@router.post("/leads/{lead_id}/schedule", response_model=LeadOut)
def schedule_lead(lead_id: int, payload: LeadScheduleInput, db: Session = Depends(get_db),
                  user: CurrentUser = require_permissions("lead.update")):
    lead = get_lead(db, lead_id, user, for_update=True)
    if lead.status != "OPEN" or lead.followup_user_id != user.id or lead.next_followup_date is not None:
        raise Conflict("需求已不在本人的未排期待办中，请刷新列表")
    check_revision(payload.expected_revision, _lead_output(db, lead).revision, "需求资料")
    lead.next_followup_date = payload.next_followup_date
    lead.updated_by = user.username
    record_audit(db, action="LEAD_UPDATE", entity_type="lead", entity_id=lead.lead_no, actor=user.username,
                 before={"next_followup_date": None}, after={"next_followup_date": payload.next_followup_date.isoformat()})
    return _lead_output(db, lead, user=user)
