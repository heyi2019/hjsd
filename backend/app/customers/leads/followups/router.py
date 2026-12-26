from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser
from app.settings.auth.session import require_permissions
from ..lead_schemas import LeadFollowupOut, LeadOut
from .schemas import LeadFollowupInput, LeadScheduleInput
from .queries import list_history
from .writes import append_followup, schedule

router = APIRouter()


@router.get("/leads/{lead_id}/followups", response_model=list[LeadFollowupOut], response_model_exclude_unset=True)
def history(lead_id: int, customer_id: int | None = None, db: Session = Depends(get_db),
            user: CurrentUser = require_permissions("lead.read")):
    return list_history(db, lead_id, customer_id, user)


@router.post("/leads/{lead_id}/followups", status_code=201, response_model=LeadFollowupOut, response_model_exclude_unset=True)
def add_followup(lead_id: int, payload: LeadFollowupInput, db: Session = Depends(get_db),
                 user: CurrentUser = require_permissions("lead.update"),
                 key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128)):
    return append_followup(db, lead_id, payload, user, key)


@router.post("/leads/{lead_id}/schedule", response_model=LeadOut)
def schedule_lead(lead_id: int, payload: LeadScheduleInput, db: Session = Depends(get_db),
                  user: CurrentUser = require_permissions("lead.update")):
    return schedule(db, lead_id, payload, user)
