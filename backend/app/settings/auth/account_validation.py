"""账号创建及凭证变更共用的用户名、密码和文本校验。"""
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, Validation
from app.shared.user_identity import user_id_for_actor


def claim_username(session: Session, username: str) -> None:
    # 新建和改名共用命名空间。历史用户名仍标识原操作人，不能分配给其他登录账号。
    session.execute(select(func.pg_advisory_xact_lock(1212831575, 1)))
    if username.casefold() == "system" or user_id_for_actor(session, username) is not None:
        raise Conflict("用户名已存在")


def required_text(value: object, *, message: str) -> str:
    if not isinstance(value, str):
        raise Validation(message)
    normalized = value.strip()
    if not normalized:
        raise Validation(message)
    return normalized


def required_password(value: object) -> str:
    if not isinstance(value, str) or len(value) < 8:
        raise Validation("密码至少需要 8 位", details={"field": "password"})
    if len(value) > 128:
        raise Validation("密码不能超过 128 位", details={"field": "password"})
    return value
