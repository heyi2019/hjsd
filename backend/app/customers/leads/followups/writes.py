from sqlalchemy.orm import Session

from app.core.errors import Conflict
from app.core.security import CurrentUser
from app.core.write_revision import check_revision
from app.shared.audit import record_audit
from app.shared.idempotency import reserve_idempotency
from app.shared.user_identity import actor_display_names
from ..lead_output import _lead_output
from ..leads_queries import get_lead
from .schemas import LeadFollowupInput, LeadScheduleInput
from .queries import ACTION, followup_output

def append_followup(db: Session, lead_id: int, payload: LeadFollowupInput, user: CurrentUser, key: str):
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


def schedule(db: Session, lead_id: int, payload: LeadScheduleInput, user: CurrentUser):
    lead = get_lead(db, lead_id, user, for_update=True)
    if lead.status != "OPEN" or lead.followup_user_id != user.id or lead.next_followup_date is not None:
        raise Conflict("需求已不在本人的未排期待办中，请刷新列表")
    check_revision(payload.expected_revision, _lead_output(db, lead).revision, "需求资料")
    lead.next_followup_date = payload.next_followup_date
    lead.updated_by = user.username
    record_audit(db, action="LEAD_UPDATE", entity_type="lead", entity_id=lead.lead_no, actor=user.username,
                 before={"next_followup_date": None}, after={"next_followup_date": payload.next_followup_date.isoformat()})
    return _lead_output(db, lead, user=user)
