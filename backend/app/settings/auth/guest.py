"""游客仅能换取静态演示快照，邀请码不能用于员工认证。"""
from hashlib import sha256
from secrets import choice
from time import time

from fastapi import APIRouter, Depends, Request, Response
from pydantic import Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied, RateLimited
from app.core.ratelimit import login_limiter
from app.core.schemas import RequestModel
from app.core.security import CurrentUser
from app.domain.options import OptionSet
from app.domain.users import Team
from app.settings.auth.guest_snapshot import snapshot
from app.settings.auth.router import _client_ip
from app.settings.auth.session import get_current_user
from app.shared.audit import record_audit
from app.shared.team_scope import current_team, reset_scope

router = APIRouter(prefix="/guest", tags=["游客演示"])
_CODE = "GUEST_INVITATION"
_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


class GuestAccess(RequestModel):
    code: str = Field(min_length=1, max_length=32)


class GuestChange(RequestModel):
    enabled: bool


@router.post("/invitation")
def change_invitation(payload: GuestChange, response: Response, db: Session = Depends(get_db),
                      actor: CurrentUser = Depends(get_current_user)) -> dict:
    if not actor.is_admin or current_team(db) is None:
        raise PermissionDenied("仅平台管理员可在当前工作室管理游客邀请")
    response.headers["Cache-Control"] = "no-store"
    db.execute(select(Team.id).where(Team.id == current_team(db)).with_for_update())
    row = db.scalar(select(OptionSet).where(OptionSet.code == _CODE).with_for_update())
    if row is None:
        row = OptionSet(code=_CODE, label="游客邀请", group="SYSTEM", editable=False, created_by=actor.username)
        db.add(row)
    code = None
    expires = None
    row.options = []
    if payload.enabled:
        code = "".join(choice(_ALPHABET) for _ in range(12))
        expires = int(time()) + 86400
        row.options = [{"digest": sha256(code.encode()).hexdigest(), "expires": expires}]
    row.updated_by = actor.username
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="guest_invitation", entity_id=current_team(db),
                 actor=actor.username, after={"enabled": payload.enabled, "expires": expires})
    return {"code": code, "expires": expires}


@router.post("/preview")
def preview(payload: GuestAccess, request: Request, response: Response, db: Session = Depends(get_db)) -> dict:
    response.headers["Cache-Control"] = "no-store"
    if not login_limiter.is_allowed(f"guest:{_client_ip(request)}", 30, 60):
        raise RateLimited("尝试过于频繁，请稍后再试")
    reset_scope(db)
    digest = sha256(payload.code.strip().upper().replace("-", "").encode()).hexdigest()
    expires = db.scalar(select(OptionSet.options[0]["expires"].as_integer()).join(
        Team, Team.id == OptionSet.team_id).where(
        Team.is_active.is_(True), OptionSet.code == _CODE,
        OptionSet.options[0]["digest"].as_string() == digest))
    remaining = (expires or 0) - int(time())
    if remaining <= 0:
        raise PermissionDenied("邀请码无效或已过期")
    return snapshot(remaining)
