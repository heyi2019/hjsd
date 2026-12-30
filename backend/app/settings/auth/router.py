from __future__ import annotations

from fastapi import APIRouter, Depends, Header, Request
from sqlalchemy import literal, select, true
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AuthError, PermissionDenied, RateLimited
from app.core.ratelimit import login_limiter
from app.core.security import CurrentUser, PERM_ACCOUNT_SELF, PERM_RELEASE_READ, configured_role_name
from app.core.settings import get_settings
from app.core.tokens import build_access_token, decode_token, verify_password
from app.domain.users import CustomRole, Team, User
from app.settings.auth import credentials, release_acknowledgements
from app.settings.auth.account_output import public_user
from app.settings.auth.team_context import fixed_team_filter, select_team
from app.settings.auth.collector_settings import collector_hours
from app.settings.auth.schemas import (
    LoginOut, LoginRequest, OkOut, PasswordChange, PasswordChangeOut, SessionUserOut,
    ReleaseAcknowledgement, ReleasePlatform, ReleaseStatus, UsernameChange,
)
from app.shared.team_scope import reset_scope
from app.settings.auth.session import current_for_account, get_current_user, require_permissions

router = APIRouter(prefix="/auth", tags=["auth"])


def _client_ip(request: Request) -> str:
    """取真实客户端 IP 用于登录限流，必须抗伪造（否则攻击者每请求换一个
    X-Forwarded-For 首段即可绕过限流）。

    生产由前置 nginx 代理：nginx 以 `$remote_addr` **覆盖写入** X-Real-IP（客户端
    自带同名头会被覆盖，不可伪造），故最可信；X-Forwarded-For 用
    `$proxy_add_x_forwarded_for` **追加**真实对端到最右，客户端自带的伪造值只在左侧。
    因此取 X-Real-IP 优先、XFF 最右段兜底，**绝不取首段**。
    """
    real_ip = (request.headers.get("x-real-ip") or "").strip()
    if real_ip:
        return real_ip
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        parts = [seg.strip() for seg in forwarded.split(",") if seg.strip()]
        if parts:
            return parts[-1]
    return request.client.host if request.client else "unknown"


def _team_choices_query(user: CurrentUser):
    query = select(Team.id, Team.name).where(Team.is_active.is_(True)).order_by(Team.id)
    if not user.is_super_admin:
        query = query.where(fixed_team_filter(user)).limit(1)
    return query


def _login_result(user: User, db: Session, *, collector: bool = False) -> LoginOut:
    current = current_for_account(user, db)
    if collector:
        select_team(db, current, None)
    public = public_user(user)
    public["team_ids"] = sorted(current.team_ids)
    public["team_choices"] = [dict(row) for row in db.execute(_team_choices_query(current)).mappings()]
    public["permissions"] = sorted(current.permissions)
    role = db.get(CustomRole, user.role)
    public["role_name"] = configured_role_name(user.role, role.name if role else user.role)
    return {"access_token": build_access_token(current, password_hash=user.password_hash, expires_minutes=collector_hours(db) * 60 if collector else None, client='wechat_collector' if collector else None), "token_type": "bearer", "user": public}


@router.post("/login", response_model=LoginOut)
def login(payload: LoginRequest, request: Request, db: Session = Depends(get_db), client_type: str | None = Header(default=None, alias="X-ERP-Client")) -> LoginOut:
    reset_scope(db)
    # 登录限流：仅在生产生效（app_env=production），避免打断开发与 k6 压测。
    # PBKDF2 校验约 45ms/次，在 2 核服务器上暴力破解会显著挤占 CPU，故在 DB 查询前拦截。
    settings = get_settings()
    if settings.login_rate_limit_enabled and settings.is_production:
        if not login_limiter.is_allowed(
            f"login:{_client_ip(request)}", settings.login_rate_limit_per_minute, 60
        ):
            raise RateLimited("登录尝试过于频繁，请稍后再试")
    user = db.scalar(select(User).where(User.username == payload.username.strip()))
    if not user or not user.is_active or not verify_password(payload.password, user.password_hash):
        raise AuthError("用户名或密码错误")
    return _login_result(user, db, collector=client_type == "wechat-collector")


@router.get("/me", response_model=SessionUserOut)
def me(user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    # 由已鉴权身份驱动查询。开发身份即使没有人员记录、角色或工作室，也保留一行。
    role_code = user.roles[0] if user.roles else "VIEWER"
    identity = select(literal(user.id).label("user_id")).subquery()
    teams = _team_choices_query(user).subquery()
    rows = db.execute(
        select(User, CustomRole.name, teams.c.id, teams.c.name)
        .select_from(identity)
        .outerjoin(User, User.id == identity.c.user_id)
        .outerjoin(CustomRole, CustomRole.code == role_code)
        .outerjoin(teams, true()).order_by(teams.c.id)
    ).all()
    record, role_name, _, _ = rows[0]
    payload = public_user(record) if record else {
        "id": user.id, "username": user.username, "display_name": user.display_name,
        "role": user.roles[0] if user.roles else "VIEWER", "is_active": True,
    }
    # 开发身份可能与同编号人员的角色和范围不同，返回鉴权实际采用的授权。
    choices = [{"id": key, "name": name} for _, _, key, name in rows if key is not None]
    payload.update(team_choices=choices, role=role_code, owner_scope=user.owner_scope, team_ids=sorted(user.team_ids),
                   pool_ids=sorted(user.pool_ids), permissions=sorted(user.permissions))
    payload["role_name"] = configured_role_name(role_code, role_name or role_code)
    return payload


def _password_access(user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> CurrentUser:
    if not user.has(PERM_ACCOUNT_SELF):
        current = db.get(User, user.id)
        if not current or not current.must_change_password:
            raise PermissionDenied("当前角色无权修改个人资料")
    return user


@router.post("/change-password", response_model=PasswordChangeOut)
def change_password(payload: PasswordChange, user: CurrentUser = Depends(_password_access), db: Session = Depends(get_db)) -> PasswordChangeOut:
    credentials.change_password(
        db,
        user.id,
        old_password=payload.old_password,
        new_password=payload.new_password,
        actor=user.username,
    )
    account = db.get(User, user.id)
    return {"ok": True, "access_token": build_access_token(user, password_hash=account.password_hash)}


@router.post("/change-username", response_model=LoginOut)
def change_username(
    payload: UsernameChange,
    user: CurrentUser = require_permissions(PERM_ACCOUNT_SELF),
    db: Session = Depends(get_db),
) -> LoginOut:
    account = credentials.change_username(
        db, user.id, username=payload.username, current_password=payload.current_password,
    )
    return _login_result(account, db)


@router.post("/logout", response_model=OkOut)
def logout(authorization: str | None = Header(default=None, alias="Authorization"), db: Session = Depends(get_db)) -> OkOut:
    if authorization:
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() == "bearer" and token:
            payload = decode_token(token)
            if payload.get("dev_only") is True and not get_settings().is_development:
                raise AuthError("开发环境凭证不能用于当前环境")
            if payload.get("purpose") in ("wechat_collector_grant", "wechat_bridge_proof"):
                raise AuthError("授权码不能用作登录凭证")
            jti = payload.get("jti")
            if jti is not None and (not isinstance(jti, str) or not jti.strip()):
                raise AuthError("登录凭证内容无效")
            if jti:
                credentials.revoke_token(db, jti=jti, expires_at=int(payload.get("exp", 0)))
    return {"ok": True}


@router.get("/release-acknowledgement", response_model=ReleaseStatus)
def release_status(version: str, platform: ReleasePlatform, user: CurrentUser = require_permissions(PERM_RELEASE_READ),
                   db: Session = Depends(get_db)) -> ReleaseStatus:
    return ReleaseStatus(acknowledged=release_acknowledgements.acknowledged(db, user, version, platform))


@router.post("/release-acknowledgement", response_model=ReleaseStatus)
def acknowledge_release(payload: ReleaseAcknowledgement, user: CurrentUser = require_permissions(PERM_RELEASE_READ),
                        db: Session = Depends(get_db)) -> ReleaseStatus:
    release_acknowledgements.acknowledge(db, user, payload.version, payload.platform)
    return ReleaseStatus(acknowledged=True)
