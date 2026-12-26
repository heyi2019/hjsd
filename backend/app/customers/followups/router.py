from app.customers.leads.lead_schemas import LeadFollowupOut
from app.customers.wechat.response_schemas import FollowupOutput
from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.core.schemas import PageOut
from app.settings.auth.session import require_permissions
from .queries import customer_history_keys, customer_history_page

router = APIRouter(tags=['微信人工跟进'])


@router.get('/wechat/customers/{customer_id}/latest-followup', response_model=FollowupOutput | LeadFollowupOut | None,
            response_model_exclude_unset=True)
def latest_customer_followup(customer_id: int, db: Session = Depends(get_db),
                             user: CurrentUser = require_permissions(PERM_CUSTOMER_READ)):
    rows = customer_history_page(db, customer_history_keys(db, customer_id, user), 0, 1, customer_id)
    return rows[0] if rows else None


@router.get('/wechat/customers/{customer_id}/followups', response_model=PageOut[FollowupOutput | LeadFollowupOut],
            response_model_exclude_unset=True)
def customer_followups(customer_id: int, limit: int = Query(10, ge=1, le=100), offset: int = Query(0, ge=0),
                       db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_CUSTOMER_READ)):
    keys = customer_history_keys(db, customer_id, user)
    return {"items": customer_history_page(db, keys, offset, limit, customer_id),
            "total": db.scalar(select(func.count()).select_from(keys)), "limit": limit, "offset": offset}
