"""工作室整批收支的预检、并发防重和入账留痕。"""
from datetime import datetime
from decimal import Decimal
from hashlib import sha256

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.actor import actor_name
from app.core.errors import Conflict, ErrorCode
from app.core.money import ZERO
from app.core.request_context import duplicate_confirmation
from app.core.security import CurrentUser
from app.core.write_revision import write_revision
from app.domain.foundation import AuditLog, IdempotencyRecord
from app.domain.users import User
from app.shared.audit import record_audit
from app.shared.idempotency import _payload_digest
from app.shared.team_scope import current_team

SCOPE = "studio-imports"


class ImportDraft(BaseModel):
    file_digest: str

    @classmethod
    def from_content(cls, content: bytes) -> "ImportDraft":
        return cls(file_digest=sha256(content).hexdigest())


class PreviousImport(BaseModel):
    imported_at: datetime
    actor: str
    count: int
    income: Decimal
    expense: Decimal
    confirmation: str
    reference: str = Field(exclude=True)


def batch_signature(entries: list[dict]) -> str:
    # 按实际入账字段比对，不受另存、换行序影响。保留同一批中相同行的出现次数。
    return write_revision(SCOPE, sorted(
        write_revision(row["pool_id"], row["occurred_on"], row["direction"], row["category"],
                       row["amount"], row["note"]) for row in entries
    ))


def _previous(db: Session, signature: str, content: bytes) -> tuple[str, datetime, str] | None:
    team = current_team(db)
    audit = db.scalar(select(AuditLog).where(
        AuditLog.team_id == team, AuditLog.entity_type == "studio_import", AuditLog.entity_id == signature,
    ).order_by(AuditLog.id.desc()).limit(1))
    if audit:
        return f"audit:{audit.id}", audit.occurred_at, audit.actor
    # 老版本只有文件摘要和成功回执，仍可拦截同工作室原文件的再次提交。
    receipt = db.scalar(select(IdempotencyRecord).where(
        IdempotencyRecord.team_id == team, IdempotencyRecord.scope == SCOPE,
        IdempotencyRecord.payload_hash == _payload_digest(SCOPE, ImportDraft.from_content(content)),
        IdempotencyRecord.response.is_not(None),
    ).order_by(IdempotencyRecord.id.desc()).limit(1))
    if receipt is None:
        return None
    actor = db.scalar(select(User.username).where(User.id == receipt.user_id))
    return f"receipt:{receipt.id}", receipt.created_at, actor or f"用户编号 {receipt.user_id}"


def check_batch(db: Session, user: CurrentUser, content: bytes, entries: list[dict], *,
                for_update: bool) -> PreviousImport | None:
    signature = batch_signature(entries)
    if for_update:
        # 先等同一批的其他事务完成，再以新快照检查最近成功记录。预检始终只读。
        db.execute(select(func.pg_advisory_xact_lock(int(signature[:15], 16))))
    previous = _previous(db, signature, content)
    if previous is None:
        return None
    reference, imported_at, actor = previous
    confirmation = write_revision(current_team(db), user.id, signature, reference)
    if for_update and duplicate_confirmation.get() != confirmation:
        raise Conflict("相同批次已导入，请重新预检并核对上次入账记录。", code=ErrorCode.POSSIBLE_DUPLICATE)
    return PreviousImport(
        reference=reference, imported_at=imported_at, actor=actor, count=len(entries),
        income=sum((row["amount"] for row in entries if row["direction"] == "IN"), ZERO),
        expense=sum((row["amount"] for row in entries if row["direction"] == "OUT"), ZERO),
        confirmation=confirmation,
    )


def record_batch(db: Session, user: CurrentUser, entries: list[dict], flow_numbers: list[str],
                 previous: PreviousImport | None) -> None:
    record_audit(
        db, action="STUDIO_IMPORT", entity_type="studio_import", entity_id=batch_signature(entries),
        actor=actor_name(user), reason="已核实为另一批业务，确认再次导入" if previous else None,
        after={"count": len(entries), "flow_numbers": flow_numbers,
               "previous_import": previous.reference if previous else None},
    )
