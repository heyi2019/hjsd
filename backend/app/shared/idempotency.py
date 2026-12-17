"""请求幂等：数据库唯一约束串行化重复提交。"""
from __future__ import annotations

import hashlib
import json
import re

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, ErrorCode, Validation
from app.domain.foundation import IdempotencyRecord
from app.shared.duplicate_payment import check_recent_payment


def _payload_digest(key: str, payload: BaseModel) -> str:
    if not re.fullmatch(r"[!-~]{1,128}", key):
        raise Validation("Idempotency-Key 必须为 1 至 128 个可见 ASCII 字符")
    data = payload.model_dump(mode="json")
    # 新的并发校验字段未提供时沿用原草稿摘要，历史回执仍可核单。
    if isinstance(data, dict) and data.get("expected_revision") is None:
        data.pop("expected_revision", None)
    body = json.dumps(
        data, sort_keys=True, separators=(",", ":"), ensure_ascii=False,
    )
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def confirmed_response(
    db: Session, *, user_id: int, scope: str, key: str, payload: BaseModel,
) -> dict | None:
    """只查已提交的同一份草稿，不占用请求键，也不执行原操作。"""
    return db.scalar(select(IdempotencyRecord.response).where(
        IdempotencyRecord.user_id == user_id,
        IdempotencyRecord.scope == scope,
        IdempotencyRecord.key == key,
        IdempotencyRecord.payload_hash == _payload_digest(key, payload),
    ))


def reserve_idempotency(
    db: Session, *, user_id: int, scope: str, key: str, payload: BaseModel,
) -> tuple[IdempotencyRecord | None, dict | None]:
    digest = _payload_digest(key, payload)
    inserted = db.execute(
        insert(IdempotencyRecord).values(user_id=user_id, scope=scope, key=key, payload_hash=digest)
        .on_conflict_do_nothing(index_elements=["user_id", "scope", "key"])
        .returning(IdempotencyRecord)
    ).scalar_one_or_none()
    if inserted is not None:
        check_recent_payment(db, inserted, payload)
        return inserted, None
    record = db.scalars(
        select(IdempotencyRecord).where(
            IdempotencyRecord.user_id == user_id,
            IdempotencyRecord.scope == scope,
            IdempotencyRecord.key == key,
        )
    ).one()
    if record.payload_hash != digest:
        raise Conflict("同一 Idempotency-Key 不能用于不同的请求内容", code=ErrorCode.IDEMPOTENCY_KEY_CONFLICT)
    if record.response is None:
        raise RuntimeError("幂等记录缺少成功响应")
    return None, record.response


def complete_idempotency(record: IdempotencyRecord | None, response: BaseModel) -> None:
    if record is None:
        raise RuntimeError("不能完成已回放的幂等记录")
    record.response = response.model_dump(mode="json")
