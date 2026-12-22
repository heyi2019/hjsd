"""auth.session：当前用户解析与数据范围（owner scope）判定——需查库的部分。

2026-11-18 架构归位：`core/security.py` 原先同时承担两件事——
1. 纯技术能力：角色/权限常量、`CurrentUser` 数据类、令牌载荷校验、依赖工厂；
2. 需查库的能力：按令牌取当前用户、按负责人范围过滤记录。

第 2 类依赖 ORM（`User` / `RevokedToken`），留在 core 层会造成
`core → domain` 的反向边（core ↔ domain 环）。故上移到 auth 域：
认证本就是业务域，`app/auth` 已有 router 与 service，归属自然。

**口径不变**：可见性判定仍是 owner_scope + is_admin + TEAM 成员关系，
与迁移前逐字一致。
"""
from __future__ import annotations

import hmac
from dataclasses import replace

from fastapi import Depends, Header, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AuthError, ErrorCode, PermissionDenied
from app.core.security import (
    DEV_USERS,
    CurrentUser,
    ADMIN_ROLES,
    effective_grants,
    user_from_payload,
)
from app.core.settings import Settings, get_settings
from app.core.tokens import credential_stamp, decode_token
from app.settings.auth.team_grants import restrict_team_grants
from app.settings.auth.team_context import select_team
from app.shared.team_scope import bind_team, current_team, reset_scope
from app.domain.users import CustomRole, RevokedToken, Team, User


def role_for_delegation_check(account: User, db: Session, *, lock_grants: bool = False) -> CurrentUser:
    """仅用于比较被管理人的完整角色，不能作为登录身份。"""
    custom = db.get(CustomRole, account.role, with_for_update={"read": True} if lock_grants else None,
                    populate_existing=lock_grants) if account.role not in ADMIN_ROLES else None
    if account.role.startswith("CUSTOM_") and account.role not in ADMIN_ROLES and custom is None:
        raise AuthError("角色不存在，请联系管理员")
    if custom is not None and (custom.is_deleted or not custom.is_active):
        raise AuthError("角色已停用，请联系管理员")
    current = CurrentUser.build(
        id=account.id, username=account.username, display_name=account.display_name,
        roles=[account.role], pool_ids=frozenset(account.pool_ids or []),
        team_ids=frozenset(account.team_ids or []), owner_scope=account.owner_scope,
        custom_permissions=frozenset(custom.permissions) if custom and account.role.startswith("CUSTOM_") else None,
    )
    if custom:
        current = replace(current, permissions=effective_grants(custom.permissions))
    return current


def current_for_account(account: User, db: Session, *, lock_grants: bool = False) -> CurrentUser:
    current = role_for_delegation_check(account, db, lock_grants=lock_grants)
    return restrict_team_grants(current, db, lock=lock_grants)


def session_team(user: CurrentUser, db: Session, *, lock: bool = False) -> CurrentUser:
    """只给未分组的登录身份补充测试团队，不改变员工档案或角色。"""
    if user.team_ids:
        return user
    query = select(Team.id).where(Team.code == "team_02", Team.name == "测试", Team.is_active.is_(True))
    key = db.scalar(query.with_for_update(read=True) if lock else query)
    if key is None:
        return user
    return restrict_team_grants(replace(user, team_ids=frozenset({key})), db, lock=lock)


def get_current_user(
    request: Request,
    authorization: str | None = Header(default=None, alias="Authorization"),
    x_dev_user: str | None = Header(default=None, alias="X-Dev-User"),
    settings: Settings = Depends(get_settings),
    db: Session = Depends(get_db),
) -> CurrentUser:
    reset_scope(db)
    identity = _resolve_identity(request, authorization, x_dev_user, settings, db)
    user = session_team(identity, db, lock=request.method in {"POST", "PUT", "PATCH", "DELETE"})
    path = request.url.path.removeprefix(settings.api_prefix)
    organization = path.startswith(("/teams", "/roles", "/users")) and path != "/users/options"
    if path not in {"/auth/me", "/auth/change-password", "/auth/change-username"}:
        select_team(db, user, request.headers.get("x-team-id"), organization=organization,
                    development_alias=bool(not authorization and settings.is_development and x_dev_user))
    elif len(identity.team_ids) == 1:
        bind_team(db, next(iter(user.team_ids)), organization=user.is_admin)
    return replace(user, active_team_id=current_team(db))


def _resolve_identity(request: Request, authorization: str | None, x_dev_user: str | None,
                      settings: Settings, db: Session) -> CurrentUser:
    """解析当前登录用户；无凭证返回 401 AUTH_REQUIRED。"""
    if authorization:
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token:
            raise AuthError("登录凭证格式无效")
        payload = decode_token(token, settings=settings)
        if payload.get("dev_only") is True and not settings.is_development:
            raise AuthError("开发环境凭证不能用于当前环境")
        if payload.get("purpose") in ("wechat_collector_grant", "wechat_bridge_proof"):
            raise AuthError("授权码不能用作登录凭证")
        if payload.get("client") == "wechat_collector":
            if not (request.url.path.startswith(f"{settings.api_prefix}/wechat/") or request.url.path == f"{settings.api_prefix}/auth/me"):
                raise PermissionDenied("采集助手登录仅可访问微信采集相关功能")
            request.state.wechat_collector = True
        jti = payload.get("jti")
        if jti is not None and (not isinstance(jti, str) or not jti.strip()):
            raise AuthError("登录凭证内容无效")
        if jti and db.get(RevokedToken, jti):
            raise AuthError("登录已退出，请重新登录")
        try:
            user_id = int(payload.get("sub", 0))
        except (TypeError, ValueError) as error:
            raise AuthError("登录凭证内容无效") from error
        # 业务写入期间固定登录人的权限、团队和资金范围。组织维护按目标编号排序加锁，避免自锁升级。
        path = request.url.path.removeprefix(settings.api_prefix)
        lock_grants = request.method in {"POST", "PUT", "PATCH", "DELETE"} and not path.startswith(
            ("/auth/", "/users", "/teams", "/roles", "/wechat/", "/artwork/"))
        account = db.get(User, user_id, with_for_update={"read": True} if lock_grants else None,
                         populate_existing=lock_grants)
        if account is not None and account.username == payload.get("username"):
            if not account.is_active:
                raise AuthError("账号已停用，请联系管理员")
            stamp = payload.get("credential_stamp")
            if (stamp is None and not settings.is_development) or (
                stamp is not None and (not isinstance(stamp, str) or not stamp.isascii() or not hmac.compare_digest(stamp, credential_stamp(account.password_hash, settings=settings)))
            ):
                raise AuthError("登录凭证已失效，请重新登录", code=ErrorCode.SESSION_INVALIDATED)
            permitted_paths = {f"{settings.api_prefix}/auth/me", f"{settings.api_prefix}/auth/change-password"}
            if account.must_change_password and request.url.path not in permitted_paths:
                raise PermissionDenied("请先修改初始密码", code=ErrorCode.PASSWORD_CHANGE_REQUIRED)
            # JWT 只证明 token 曾由服务签发；角色、数据范围和池授权以当前
            # 数据库记录为准，使停用/改权在旧 token 未过期时也立即生效。
            return current_for_account(account, db, lock_grants=lock_grants)
        if account is not None and payload.get("credential_stamp") is not None:
            raise AuthError("登录用户名已变更，请重新登录", code=ErrorCode.SESSION_INVALIDATED)
        if settings.is_development:
            # 开发/测试环境允许用签名 token 模拟尚未落库的角色，便于权限链路验证。
            return user_from_payload(payload)
        raise AuthError("登录账号不存在或凭证已失效")

    if settings.is_development and x_dev_user:
        user = DEV_USERS.get(x_dev_user.strip().lower())
        if user is None:
            raise AuthError(f"未知的开发态用户 {x_dev_user}")
        role = db.get(CustomRole, user.roles[0]) if user.roles and not user.is_admin else None
        if role is not None:
            if role.is_deleted or not role.is_active:
                raise AuthError("角色已停用，请联系管理员")
            return replace(user, permissions=effective_grants(role.permissions))
        return user

    raise AuthError("未登录或凭证已失效")


def require_permissions(*codes: str, require_all: bool = True):
    """权限依赖工厂：`user: CurrentUser = Depends(require_permissions("pool.manage"))`。"""

    def dependency(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
        missing = [code for code in codes if not user.has(code)]
        should_fail = missing if require_all else len(missing) == len(codes)
        if should_fail:
            raise PermissionDenied(
                "当前角色无权执行该操作",
                details={"required": list(codes), "missing": missing},
            )
        return user

    return Depends(dependency)


__all__ = [
    "get_current_user",
    "require_permissions",
]
