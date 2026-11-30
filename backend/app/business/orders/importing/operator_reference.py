"""完整回流中的在职操作人名称解析。"""
import re

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.users import User
from app.shared.user_identity import user_id_for_actor


def resolve_operators(session: Session, raw: str, details: dict) -> list[int] | None:
    name = raw.strip()
    if not name or name in {"-", "—"}:
        return None
    split_names = [part.strip() for part in re.split(r"[、,，]", name) if part.strip()]
    candidates = {name, *split_names}
    users = session.execute(select(User.id, User.username, User.display_name).where(
        User.is_active.is_(True), or_(User.username.in_(candidates), User.display_name.in_(candidates)),
    )).all()
    def matches(value: str) -> set[int]:
        ids = {user.id for user in users if user.username == value or user.display_name == value}
        actor_id = user_id_for_actor(session, value, active_only=True)
        if actor_id is not None:
            ids.add(actor_id)
        return ids
    full = matches(name)
    parts = [name] if len(full) == 1 else split_names
    result = []
    for part in parts:
        ids = full if part == name else matches(part)
        if len(ids) != 1:
            raise Validation("操作人无法唯一匹配在职员工", details=details)
        result.append(next(iter(ids)))
    if len(result) != len(set(result)):
        raise Validation("操作人不能重复", details=details)
    return result or None
