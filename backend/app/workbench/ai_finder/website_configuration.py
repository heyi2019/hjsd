"""AI 找号网站配置；保存地址不发起网站请求。"""
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE
from app.domain.options import OptionSet
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import AI_SEARCH_WEBSITE_CODE
from app.shared.options.option_store import ensure_locked

CODE = AI_SEARCH_WEBSITE_CODE
router = APIRouter(tags=["AI search configuration"])
access = require_permissions(PERM_OPTION_SET_MANAGE)


class WebsiteIn(BaseModel):
    website_url: str = Field(max_length=2048)


def load_website_url(db: Session) -> str:
    return db.scalar(select(OptionSet.description).where(OptionSet.code == CODE)) or ""


@router.get("/ai-search-configuration")
def get_configuration(db: Annotated[Session, Depends(get_db)], user: CurrentUser = access) -> dict:
    return {"website_url": load_website_url(db)}


@router.put("/ai-search-configuration")
def save_configuration(payload: WebsiteIn, db: Annotated[Session, Depends(get_db)], user: CurrentUser = access) -> dict:
    value = payload.website_url.strip()
    if value:
        try:
            parsed = urlsplit(value)
            valid = parsed.scheme in {"http", "https"} and bool(parsed.hostname) and not parsed.username and not parsed.password and not any(c.isspace() or ord(c) < 32 for c in value)
            parsed.port
        except ValueError:
            valid = False
        if not valid:
            raise Validation("请输入有效的 HTTP 或 HTTPS 网址，且不能包含账号密码")
    row = ensure_locked(db, CODE, "AI 找号网址", user.username)
    before = row.description or ""
    row.description = value
    row.updated_by = user.username
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_search_configuration", entity_id=CODE, actor=user.username, before={"website_url": before}, after={"website_url": value})
    db.flush()
    return {"website_url": value}
