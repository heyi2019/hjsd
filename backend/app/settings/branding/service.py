"""系统名称和 Logo。公开读取无需工作室，写入仅限管理员，配置和审计在同一事务内。"""
from base64 import b64decode, b64encode
from hashlib import sha256
import re
from typing import Annotated

from pydantic import BaseModel, BeforeValidator, Field
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, NotFound, PermissionDenied, Validation
from app.core.schemas import RequestModel
from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.domain.options import OptionSet
from app.settings.branding import BRANDING_CODE, LOGO_CODE
from app.settings.branding.logo import render_logo
from app.shared.audit import record_audit


def _normalize_name(value: object) -> str:
    if not isinstance(value, str) or re.search(r"[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]", value):
        raise ValueError("系统名称不能包含控制字符或换行")
    return value.strip()


SystemName = Annotated[str, Field(min_length=1, max_length=32), BeforeValidator(_normalize_name)]


class BrandingOut(BaseModel, extra="forbid", frozen=True):
    name: SystemName
    logo: str | None = Field(pattern=r"^[0-9a-f]{64}$")


class BrandingUpdate(RequestModel):
    name: SystemName
    expected: BrandingOut
    # 省略保留现有 Logo，null 清除，字符串为上传图片的原始 Base64。
    logo: str | None = None


DEFAULT_BRANDING = BrandingOut(name="宜游轩 ERP", logo=None)
_TABLE = OptionSet.__table__


def _global(code: str):
    # 严格限定无团队归属的内部配置。只在请求事务的连接上操作，不切换会话的工作室。
    return (_TABLE.c.team_id.is_(None) & (_TABLE.c.code == code)
            & (_TABLE.c.group == "SYSTEM") & _TABLE.c.editable.is_(False))


def _lock(db: Session, code: str, label: str, actor: str) -> list:
    connection = db.connection()
    connection.execute(insert(_TABLE).values(
        team_id=None, code=code, label=label, group="SYSTEM", editable=False,
        options=[], created_by=actor, updated_by=actor,
    ).on_conflict_do_nothing())
    options = connection.scalar(select(_TABLE.c.options).where(_global(code)).with_for_update())
    if options is None:
        raise Validation("系统外观配置编码已被占用")
    return options


def _stored(options: list | None) -> BrandingOut:
    return BrandingOut.model_validate(options[0]) if options else DEFAULT_BRANDING


def read_branding(db: Session) -> BrandingOut:
    return _stored(db.connection().scalar(select(_TABLE.c.options).where(_global(BRANDING_CODE))))


def read_logo(db: Session, digest: str) -> bytes:
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise NotFound("系统 Logo 不存在")
    # 只返回当前配置指向的图，防止历史数据中孤立的图片被读取。
    active = select(_TABLE.c.options[0]["logo"].as_string()).where(_global(BRANDING_CODE)).scalar_subquery()
    options = db.connection().scalar(select(_TABLE.c.options).where(_global(LOGO_CODE), active == digest))
    if not options:
        raise NotFound("系统 Logo 不存在")
    try:
        data = b64decode(options[0]["png"], validate=True)
    except (TypeError, ValueError, KeyError) as exc:
        raise NotFound("系统 Logo 不存在") from exc
    if sha256(data).hexdigest() != digest:
        raise NotFound("系统 Logo 不存在")
    return data


def save_branding(db: Session, user: CurrentUser, payload: BrandingUpdate) -> BrandingOut:
    if not user.is_admin:
        raise PermissionDenied("仅管理员可修改系统名称与 Logo")
    image = render_logo(payload.logo) if payload.logo is not None else None
    previous = _stored(_lock(db, BRANDING_CODE, "系统名称与 Logo", user.username))
    if previous != payload.expected:
        raise Conflict("系统名称或 Logo 已被修改，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    digest = previous.logo
    if "logo" in payload.model_fields_set:
        _lock(db, LOGO_CODE, "系统 Logo", user.username)
        digest = sha256(image).hexdigest() if image else None
        db.connection().execute(update(_TABLE).where(_global(LOGO_CODE)).values(
            options=[{"png": b64encode(image).decode("ascii")}] if image else [], updated_by=user.username,
        ))
    current = BrandingOut(name=payload.name, logo=digest)
    db.connection().execute(update(_TABLE).where(_global(BRANDING_CODE)).values(
        options=[current.model_dump()], updated_by=user.username,
    ))
    record_audit(
        db, action=AuditAction.OPTION_SET_UPDATE, entity_type="option_set", entity_id=BRANDING_CODE,
        actor=user.username, before=previous.model_dump(), after=current.model_dump(),
    )
    return current
