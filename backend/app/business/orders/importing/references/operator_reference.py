"""完整回流中的在职操作人名称解析。"""
import re

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.users import User
from app.shared.user_identity import former_active_user_ids


def resolve_operators(session: Session, raw: str, details: dict) -> list[int] | None:
    name = raw.strip()
    if not name or name in {"-", "—"}:
        return None
    split_names = [part.strip() for part in re.split(r"[、,，]", name) if part.strip()]
    candidates = {name, *split_names}
    labeled = User.display_name + "（" + User.username + "）"
    users = session.execute(select(User.id, User.username, User.display_name).where(
        User.is_active.is_(True), or_(User.username.in_(candidates), User.display_name.in_(candidates), labeled.in_(candidates)),
    )).all()
    former = former_active_user_ids(session, list(candidates))
    def matches(value: str) -> set[int]:
        ids = {user.id for user in users if user.username == value or user.display_name == value or f"{user.display_name}（{user.username}）" == value}
        return ids | former.get(value, set())
    full = matches(name)
    if len(full) > 1 or (not full and not split_names):
        raise Validation("操作人无法唯一匹配在职员工", details=details)
    parts = [name] if len(full) == 1 else split_names
    result = []
    for part in parts:
        ids = full if part == name else matches(part)
        if len(ids) != 1:
            raise Validation("操作人无法唯一匹配在职员工", details=details)
        result.append(next(iter(ids)))
    if len(result) != len(set(result)):
        raise Validation("操作人不能重复", details=details)
    return result
