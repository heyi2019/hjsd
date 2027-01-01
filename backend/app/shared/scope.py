"""负责人和资金账户的数据可见范围。

2026-11-18 架构归位：`owner_scope_ids` / `owner_scope_filter` 原在
`app/core/security.py`，后因需要查 `User`（TEAM 成员关系）上移到
`app/auth/session.py`。但它同时被 auth / shared / stocks / parties 四个包引用，
放 auth 会让 shared 反向依赖 auth（形成 `auth ↔ shared` 双向环）。

归位到 shared 的理由：它是**数据范围口径**，不属于认证域，也不属于任何业务域——
被 ≥2 个业务域直接引用，且只依赖 core（CurrentUser）与 domain（User ORM）。

**口径不变**：可见性判定仍是 owner_scope + is_admin + TEAM 成员关系，
与迁移前逐字一致。
"""
from __future__ import annotations

from sqlalchemy import ColumnElement, Select, cast, false, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_CUSTOMER_READ
from app.domain.parties import Customer
from app.domain.trade_models.order import Order
from app.domain.users import Team, User


def owner_scope_ids(session: Session, user: CurrentUser) -> set[int] | None:
    """Resolve the owner ids visible to a user, including TEAM membership."""
    if user.is_admin or user.owner_scope == "ALL":
        return None
    if user.owner_scope != "TEAM" or not user.team_ids:
        return {user.id}

    active = session.scalars(select(Team.id).where(Team.is_active.is_(True), Team.id.in_(user.team_ids))).all()
    if not active:
        return {user.id}
    matching_team = or_(*(cast(User.team_ids, JSONB).contains([team_id]) for team_id in active))
    return {user.id, *session.scalars(select(User.id).where(matching_team)).all()}


def order_scope_filter(user: CurrentUser, session: Session) -> ColumnElement | None:
    ids = owner_scope_ids(session, user)
    return None if ids is None else Order.has_any_operator(ids)


def owner_scope_filter(
    column: ColumnElement, user: CurrentUser, session: Session
) -> ColumnElement | None:
    """返回 owner-scoped 表的 SQL 谓词；None 表示不受限。"""
    ids = owner_scope_ids(session, user)
    return None if ids is None else column.in_(ids)


def visible_customer_ids(session: Session, user: CurrentUser) -> Select[tuple[int]]:
    """会话与审计引用档案时，读取权限和客户负责人范围同时生效。"""
    stmt = select(Customer.id)
    if not user.has(PERM_CUSTOMER_READ):
        return stmt.where(false())
    scope = owner_scope_filter(Customer.owner_id, user, session)
    return stmt if scope is None else stmt.where(scope)


def wechat_owner_ids(session: Session, user: CurrentUser) -> set[int] | None:
    """微信独立范围。明确授权全量时保留旧行为，团队只包含有效团队及本人。"""
    if user.is_admin or user.has("wechat.read.all"):
        return None
    owners = {user.id}
    if user.has("wechat.read.team"):
        for team_id in user.team_ids:
            owners.update(team_member_ids(session, team_id))
    return owners


def team_member_ids(session: Session, team_id: int) -> set[int]:
    """按当前团队成员关系查找人员，包含停用人员的历史记录。"""
    if not session.scalar(select(Team.is_active).where(Team.id == team_id)):
        return set()
    return set(session.scalars(select(User.id).where(cast(User.team_ids, JSONB).contains([team_id]))).all())


def visible_pool_ids(
    user: CurrentUser | None,
    *,
    pool_id: int | None = None,
) -> list[int] | None:
    """None 表示不限制；空列表表示没有可见账户。"""
    if pool_id is not None:
        return [pool_id] if user is None or user.can_see_pool(pool_id) else []
    if user is None or user.is_admin:
        return None
    return sorted(user.pool_ids)


__all__ = ["owner_scope_filter", "owner_scope_ids", "team_member_ids", "wechat_owner_ids", "visible_customer_ids", "visible_pool_ids"]
