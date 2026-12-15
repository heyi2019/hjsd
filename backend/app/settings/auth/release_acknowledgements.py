"""发布说明的个人确认记录。审计日志只追加，账号改名后仍按用户 ID 查询。"""
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode
from app.core.security import CurrentUser
from app.core.settings import get_settings
from app.domain.foundation import AuditLog
from app.settings.auth.schemas import ReleasePlatform
from app.shared.audit import record_audit

_ACTION = "RELEASE_ACKNOWLEDGE"
_ENTITY = "release_acknowledgement"


def _key(user: CurrentUser, version: str, platform: ReleasePlatform) -> str:
    if version != get_settings().app_version:
        raise Conflict("系统版本已变更，请刷新后查看最新说明", code=ErrorCode.VERSION_CONFLICT)
    return f"{user.id}:{platform}:{version}"


def acknowledged(db: Session, user: CurrentUser, version: str, platform: ReleasePlatform) -> bool:
    return _exists(db, _key(user, version, platform))


def _exists(db: Session, key: str) -> bool:
    return db.scalar(select(AuditLog.id).where(
        AuditLog.entity_type == _ENTITY,
        AuditLog.entity_id == key,
        AuditLog.action == _ACTION,
    ).limit(1)) is not None


def acknowledge(db: Session, user: CurrentUser, version: str, platform: ReleasePlatform) -> None:
    key = _key(user, version, platform)
    # 多标签页同时确认时，以同一把事务锁串行检查并写入。
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"{_ENTITY}:{key}"},
    )
    if _exists(db, key):
        return
    record_audit(
        db, actor=user.username, action=_ACTION, entity_type=_ENTITY, entity_id=key,
        after={"user_id": user.id, "platform": platform, "version": version},
    )
