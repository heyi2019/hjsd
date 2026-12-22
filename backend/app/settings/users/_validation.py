"""settings.users._validation：用户和团队管理的权限与字段校验。"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import AuthError, Conflict, PermissionDenied, Validation
from app.core.phone import assert_valid_phone, normalize_phone
from app.core.security import (
    CurrentUser, ADMIN_ROLES, CAPITAL_PERMISSIONS, ROLE_SUPER_ADMIN, ROLE_PERMISSIONS, PERM_USER_RESET_PASSWORD, PERM_USER_UPDATE, effective_grants,
)
from app.domain.foundation import Pool
from app.domain.users import CustomRole, Team, User
from app.settings.auth.session import role_for_delegation_check

_USER_MUTABLE_FIELDS = frozenset(
    {
        "display_name", "role", "owner_scope", "pool_ids", "team_ids", "phone", "note",
        "is_active", "handover_user_id", "handover_note",
    }
)
_TEAM_MUTABLE_FIELDS = frozenset({"name", "description", "is_active", "team_type",
                                  "contact_name", "contact_phone", "member_limit", "expires_on", "enabled_modules"})


def can_delegate_role(actor: CurrentUser, code: str, permissions: set[str] | frozenset[str]) -> bool:
    """委派不能传递组织管理权，也不能通过新账号获得额外业务能力。"""
    privileged = {"user.manage", "user.status", "role.manage", "role.create", "role.status", "role.delete", "team.create", "team.status",
                  "user.reset-password", "user.update"}
    return (code not in ADMIN_ROLES and code not in actor.roles and not permissions.intersection(privileged)
            and permissions <= actor.permissions)


def protect_capital_account(session: Session, actor: CurrentUser, *, target_id: int | None = None,
                            role: str | None = None) -> None:
    if actor.is_super_admin:
        return
    session.execute(select(func.pg_advisory_xact_lock(1212831575, 4)))
    target = session.get(User, target_id, with_for_update=True, populate_existing=True) if target_id else None
    for code in {role, target.role if target else None} - {None}:
        record = session.get(CustomRole, code, populate_existing=True)
        if code == ROLE_SUPER_ADMIN or (record and CAPITAL_PERMISSIONS.intersection(record.permissions)):
            raise PermissionDenied("仅超级管理员可管理该资金授权账号")


def check_account_creation(session: Session, actor: CurrentUser, payload) -> None:
    protect_capital_account(session, actor, role=payload.role)
    if actor.is_admin:
        return
    if (not actor.has("user.manage") or payload.owner_scope != "SELF" or payload.team_ids or payload.pool_ids
            or payload.phone or payload.note):
        raise PermissionDenied("授权建号仅允许本人范围、无团队和资金账户的普通用户")
    # 与角色维护及分配使用同一事务锁，校验后直到创建完成，角色权限不会被替换。
    session.execute(select(func.pg_advisory_xact_lock(1212831575, 4)))
    record = session.get(CustomRole, payload.role)
    grants = effective_grants(record.permissions) if record else ROLE_PERMISSIONS.get(payload.role)
    if grants is None or not can_delegate_role(actor, payload.role, grants):
        raise PermissionDenied("所选角色超出可分配范围")


def can_change_status(session: Session, actor: CurrentUser, target: User) -> bool:
    if not actor.has("user.status") or actor.owner_scope != "ALL" or target.id == actor.id:
        return False
    try:
        other = role_for_delegation_check(target, session)
    except AuthError:
        return False
    return (can_delegate_role(actor, target.role, other.permissions) and other.pool_ids <= actor.pool_ids
            and other.team_ids <= actor.team_ids)


def delegated_user_access(session: Session, actor: CurrentUser, target: User) -> tuple[bool, bool]:
    """资料编辑仅开放显示名。重置密码不能取得授权人没有的角色或账户范围。"""
    if (actor.id == target.id or target.role in ADMIN_ROLES or not target.is_active
            or (actor.owner_scope != "ALL" and not (
                actor.owner_scope == "TEAM" and actor.team_ids.intersection(target.team_ids or [])
            ))):
        return False, False
    edit = actor.has(PERM_USER_UPDATE)
    if not actor.has(PERM_USER_RESET_PASSWORD) or actor.owner_scope != "ALL":
        return edit, False
    try:
        other = role_for_delegation_check(target, session)
    except AuthError:
        return edit, False
    reset = (other.permissions <= actor.permissions and other.pool_ids <= actor.pool_ids
             and other.team_ids <= actor.team_ids)
    return edit, reset


def _required_bool(value: object, *, message: str) -> bool:
    if not isinstance(value, bool):
        raise Validation(message, details={"field": "is_active"})
    return value


def _optional_phone(value: object) -> str | None:
    """用户名下的手机号：空白视为未配置，非空值统一归一化并校验。"""
    if value is None:
        return None
    if not isinstance(value, str):
        raise Validation("手机号必须为文本", details={"field": "phone"})
    normalized = normalize_phone(value)
    if not normalized:
        return None
    assert_valid_phone(normalized)
    return normalized


def _check_phone_unique(session: Session, phone: str | None, *, exclude_user_id: int | None = None) -> None:
    if phone is None:
        return
    stmt = select(User.id).where(User.phone == phone)
    if exclude_user_id is not None:
        stmt = stmt.where(User.id != exclude_user_id)
    if session.scalar(stmt) is not None:
        raise Conflict("手机号已存在", details={"field": "phone"})


def _validate_id_list(value: object, *, label: str) -> list[int] | None:
    if value is None:
        return None
    if not isinstance(value, list):
        raise Validation(f"{label} ID 列表格式无效", details={"field": label})
    if any(isinstance(item, bool) or not isinstance(item, int) or item <= 0 for item in value):
        raise Validation(f"{label} ID 必须为正整数", details={"field": label})
    if len(value) != len(set(value)):
        raise Validation(f"{label} ID 不能重复", details={"field": label})
    return value


def _validate_handover_target(session: Session, user_id: int, target_id: object) -> User:
    if isinstance(target_id, bool) or not isinstance(target_id, int) or target_id <= 0:
        raise Validation("交接目标用户 ID 必须为正整数", details={"field": "handover_user_id"})
    if target_id == user_id:
        raise Validation("交接目标不能是本人", details={"field": "handover_user_id"})
    target = session.get(User, target_id)
    if target is None:
        raise Validation("交接目标用户不存在", details={"field": "handover_user_id", "user_id": target_id})
    if not target.is_active:
        raise Validation("交接目标必须是启用用户", details={"field": "handover_user_id", "user_id": target_id})
    return target


def _team_snapshot(team: Team) -> dict[str, object]:
    return {
        "code": team.code,
        "name": team.name,
        "description": team.description,
        "team_type": team.team_type,
        "enabled_modules": team.enabled_modules,
        "contact_name": team.contact_name,
        "contact_phone": team.contact_phone,
        "member_limit": team.member_limit,
        "expires_on": team.expires_on.isoformat() if team.expires_on else None,
        "is_active": team.is_active,
    }


def _check_team_ids(session: Session, team_ids: list[int] | None) -> None:
    if team_ids is None:
        return
    requested = set(team_ids)
    actual = {
        row[0]
        for row in session.execute(select(Team.id).where(Team.id.in_(requested))).all()
    }
    if actual != requested:
        raise Validation("团队不存在", details={"team_ids": sorted(requested - actual)})


def _check_pool_ids(session: Session, pool_ids: list[int] | None) -> None:
    if pool_ids is None:
        return
    requested = set(pool_ids)
    actual = {
        row[0]
        for row in session.execute(select(Pool.id).where(Pool.id.in_(requested))).all()
    }
    if actual != requested:
        raise Validation("资金账户不存在", details={"pool_ids": sorted(requested - actual)})
