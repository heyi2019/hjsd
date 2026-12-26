"""催收跟进接口与读写权限。"""
from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.security import CurrentUser
from app.settings.auth.session import require_permissions
from ._access import read_access
from ..schemas.followups import FollowupIn, FollowupOut
from ..collections import registration


router = APIRouter()
write_access = require_permissions("installment.read", "installment.pay")


@router.get("/installments/{installment_id}/followups", response_model=list[FollowupOut])
def history(installment_id: int, db: Session = Depends(get_db), user: CurrentUser = read_access):
    return registration.history(installment_id, db, user)


@router.post("/installments/{installment_id}/followups", status_code=201, response_model=FollowupOut)
def add_followup(installment_id: int, payload: FollowupIn, db: Session = Depends(get_db),
                 user: CurrentUser = write_access,
                 key: str = Header(alias="Idempotency-Key", min_length=1, max_length=128)):
    return registration.add_followup(installment_id, payload, db, user, key)
