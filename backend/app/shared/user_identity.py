"""Associate historical actor names with the same user after a login rename."""
from __future__ import annotations

from collections.abc import Sequence
from functools import lru_cache

from sqlalchemy import String, bindparam, cast, or_, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.users import User


@lru_cache(maxsize=1)
def _actor_query():
    """只复用语句结构，当前及历史账号仍在每次请求所属事务中解析。"""
    names = select(cast(User.id, String).label("user_key"), User.username.label("username"))\
        .union_all(_former_usernames()).subquery()
    return (select(names.c.username, User.id, User.display_name)
            .join(User, cast(User.id, String) == names.c.user_key)
            .where(names.c.username.in_(bindparam("actors", expanding=True))))


def _actor_matches(session: Session, usernames: Sequence[str]) -> dict[str, dict[int, str]]:
    if not usernames:
        return {}
    rows = session.execute(_actor_query(), {"actors": list(set(usernames))})
    matches: dict[str, dict[int, str]] = {}
    for name, user_id, display_name in rows:
        matches.setdefault(name, {})[user_id] = display_name
    return matches


def actor_display_names(session: Session, usernames: Sequence[str]) -> dict[str, str]:
    """批量解析登记账号；无法匹配时由调用方保留原值。"""
    matches = _actor_matches(session, usernames)
    return {name: next(iter(users.values())) for name, users in matches.items() if len(users) == 1}


def user_ids_for_actors(session: Session, usernames: Sequence[str]) -> dict[str, int]:
    """当前和历史登录名批量匹配。重名冲突沿用单人查询的判定。"""
    result = {}
    for name, users in _actor_matches(session, usernames).items():
        user_id = next(iter(users)) if len(users) == 1 else user_id_for_actor(session, name)
        if user_id is not None:
            result[name] = user_id
    return result


def _former_usernames():
    previous = AuditLog.before_json["username"].as_string()
    return select(AuditLog.entity_id.label("user_key"), previous.label("username")).where(
        AuditLog.entity_type == "user",
        AuditLog.action == AuditAction.USER_UPDATE.value,
        previous != AuditLog.after_json["username"].as_string(),
    )


def user_id_for_actor(session: Session, username: str, *, active_only: bool = False) -> int | None:
    former = _former_usernames().subquery()
    former_ids = select(former.c.user_key).where(former.c.username == username)
    stmt = select(User.id).where(or_(User.username == username, cast(User.id, String).in_(former_ids)))
    if active_only:
        stmt = stmt.where(User.is_active.is_(True))
    return session.scalar(stmt)


def former_active_user_ids(session: Session, usernames: Sequence[str]) -> dict[str, set[int]]:
    """批量解析曾用登录名，保留多账号冲突供调用方判定。"""
    if not usernames:
        return {}
    former = _former_usernames().subquery()
    rows = session.execute(
        select(former.c.username, User.id)
        .join(User, cast(User.id, String) == former.c.user_key)
        .where(former.c.username.in_(usernames), User.is_active.is_(True))
    )
    result: dict[str, set[int]] = {}
    for username, user_id in rows:
        result.setdefault(username, set()).add(user_id)
    return result


def own_actor_names(session: Session, user: CurrentUser) -> set[str]:
    """本人操作权限按账号 ID 追溯曾用名，归属有冲突的历史名称不授权。"""
    former = _former_usernames().cte()
    key = str(user.id)
    mine = select(former.c.username).where(former.c.user_key == key)
    others = select(former.c.username).where(former.c.user_key != key)
    current = select(User.username).where(User.id != user.id)
    return {user.username, *session.scalars(mine.except_(others, current))}


def actor_names(session: Session, usernames: Sequence[str]) -> list[str]:
    """Expand selected usernames to their original actor labels, without changing history."""
    names = select(
        cast(User.id, String).label("user_key"), User.username.label("username"),
    ).union_all(_former_usernames()).subquery()
    selected = select(names.c.user_key).where(names.c.username.in_(usernames))
    matching = session.scalars(select(names.c.username).where(names.c.user_key.in_(selected)))
    return list(dict.fromkeys([*usernames, *matching]))
