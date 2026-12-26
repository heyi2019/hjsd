from app.customers.leads.lead_schemas import LeadFollowupOut
from app.customers.wechat.response_schemas import FollowupOutput
from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.core.schemas import PageOut
from app.settings.auth.session import require_permissions
from .queries import customer_history_page, latest_history_record

router = APIRouter(tags=['微信人工跟进'])


@router.get('/wechat/customers/{customer_id}/latest-followup', response_model=FollowupOutput | LeadFollowupOut | None,
            response_model_exclude_unset=True)
def latest_customer_followup(customer_id: int, db: Session = Depends(get_db),
                             user: CurrentUser = require_permissions(PERM_CUSTOMER_READ)):
    return latest_history_record(db, customer_id, user)


@router.get('/wechat/customers/{customer_id}/followups', response_model=PageOut[FollowupOutput | LeadFollowupOut],
            response_model_exclude_unset=True)
def customer_followups(customer_id: int, limit: int = Query(10, ge=1, le=100), offset: int = Query(0, ge=0),
                       db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_CUSTOMER_READ)):
    return customer_history_page(db, customer_id, user, offset, limit)
