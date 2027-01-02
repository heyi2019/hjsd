"""资金导入共用的批次预检和并发防重。"""
from datetime import datetime
from hashlib import sha256

from pydantic import BaseModel, Field
from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode
from app.core.request_context import duplicate_confirmation
from app.core.security import CurrentUser
from app.core.write_revision import write_revision
from app.domain.foundation import AuditLog, IdempotencyRecord
from app.domain.users import User
from app.shared.idempotency import _payload_digest
from app.shared.team_scope import current_team


class ImportDraft(BaseModel):
    file_digest: str

    @classmethod
    def from_content(cls, content: bytes) -> "ImportDraft":
        return cls(file_digest=sha256(content).hexdigest())


class PreviousImport(BaseModel):
    imported_at: datetime
    actor: str
    count: int
    confirmation: str
    reference: str = Field(exclude=True)


def _previous(db: Session, scope: str, entity_type: str, signature: str, content: bytes,
              aliases: set[str], legacy_signatures: set[str]) -> tuple[str, datetime, str] | None:
    team = current_team(db)
    match = AuditLog.entity_id.in_(aliases | {signature})
    if legacy_signatures:
        # 新版明确填入的日期只按实际签名核对，旧规则仅用于未标版本的历史记录。
        match = or_(match, and_(AuditLog.entity_id.in_(legacy_signatures),
                                AuditLog.after_json["signature_version"].as_string().is_(None)))
    audit = db.scalar(select(AuditLog).where(
        AuditLog.team_id == team, AuditLog.entity_type == entity_type, match,
    ).order_by(AuditLog.id.desc()).limit(1))
    if audit:
        return f"audit:{audit.id}", audit.occurred_at, audit.actor
    # 老版本只有文件摘要和成功回执，仍可拦截同工作室原文件的再次提交。
    receipt = db.scalar(select(IdempotencyRecord).where(
        IdempotencyRecord.team_id == team, IdempotencyRecord.scope == scope,
        IdempotencyRecord.payload_hash == _payload_digest(scope, ImportDraft.from_content(content)),
        IdempotencyRecord.response.is_not(None),
    ).order_by(IdempotencyRecord.id.desc()).limit(1))
    if receipt is None:
        return None
    actor = db.scalar(select(User.username).where(User.id == receipt.user_id))
    return f"receipt:{receipt.id}", receipt.created_at, actor or f"用户编号 {receipt.user_id}"


def check_batch(db: Session, user: CurrentUser, content: bytes, *, scope: str, entity_type: str,
                signature: str, count: int, for_update: bool,
                aliases: set[str] | None = None, legacy_signatures: set[str] | None = None) -> PreviousImport | None:
    if for_update:
        # 先等同一批的其他事务完成，再以新快照检查最近成功记录。预检始终只读。
        db.execute(select(func.pg_advisory_xact_lock(int(signature[:15], 16))))
    previous = _previous(db, scope, entity_type, signature, content, aliases or set(), legacy_signatures or set())
    if previous is None:
        return None
    reference, imported_at, actor = previous
    confirmation = write_revision(current_team(db), user.id, signature, reference)
    if for_update and duplicate_confirmation.get() != confirmation:
        raise Conflict("相同批次已导入，请重新预检并核对上次入账记录。", code=ErrorCode.POSSIBLE_DUPLICATE)
    return PreviousImport(
        reference=reference, imported_at=imported_at, actor=actor, count=count,
        confirmation=confirmation,
    )
