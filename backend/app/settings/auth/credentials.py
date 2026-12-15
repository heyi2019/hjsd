"""登录用户名、密码与凭证撤销。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AuthError, Conflict, Validation
from app.core.tokens import hash_password, verify_password
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.users import RevokedToken, User
from app.settings.auth.account_output import user_snapshot
from app.settings.auth.account_validation import claim_username, required_password, required_text
from app.shared.audit import record_audit


def change_username(session: Session, user_id: int, *, username: str, current_password: str) -> User:
    normalized = required_text(username, message="用户名不能为空")
    if not 2 <= len(normalized) <= 64:
        raise Validation("用户名须为 2 至 64 个字符")
    account = session.scalar(
        select(User).where(User.id == user_id).with_for_update().execution_options(populate_existing=True)
    )
    if account is None or not account.is_active or not verify_password(current_password, account.password_hash):
        raise Validation("当前密码不正确")
    claim_username(session, normalized)
    if session.scalar(select(AuditLog.id).where(AuditLog.actor == normalized).limit(1)) is not None:
        raise Conflict("用户名已存在")
    before = user_snapshot(account)
    actor = account.username
    account.username = normalized
    session.flush()
    record_audit(
        session,
        action=AuditAction.USER_UPDATE,
        entity_type="user",
        entity_id=account.id,
        actor=actor,
        before=before,
        after=user_snapshot(account),
    )
    return account


def change_password(
    session: Session,
    user_id: int,
    *,
    old_password: str,
    new_password: str,
    actor: str,
) -> None:
    """改密必须校验当前密码。"""
    user = session.scalar(select(User).where(User.id == user_id).with_for_update().execution_options(populate_existing=True))
    if user is None:
        raise AuthError("原密码错误")
    if not verify_password(old_password, user.password_hash):
        raise AuthError("原密码错误")
    new_password = required_password(new_password)
    user.password_hash = hash_password(new_password)
    user.must_change_password = False
    session.flush()
    record_audit(
        session,
        action=AuditAction.PASSWORD_CHANGE,
        entity_type="user",
        entity_id=user.id,
        actor=actor,
    )


def reset_password(
    session: Session,
    user_id: int,
    *,
    password: str,
    actor: str,
) -> None:
    user = session.scalar(select(User).where(User.id == user_id).with_for_update().execution_options(populate_existing=True))
    if user is None:
        raise Validation("用户不存在")
    password = required_password(password)
    user.password_hash = hash_password(password)
    user.must_change_password = True
    session.flush()
    record_audit(
        session,
        action=AuditAction.PASSWORD_RESET,
        entity_type="user",
        entity_id=user.id,
        actor=actor,
    )


def revoke_token(session: Session, *, jti: str, expires_at: int) -> None:
    """登记已退出的 JWT；幂等交给主键 merge。"""
    session.merge(RevokedToken(jti=jti, expires_at=expires_at))
