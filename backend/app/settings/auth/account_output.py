"""账号的公开字段和审计快照分别按白名单输出。"""
from app.domain.users import User
from app.core.write_revision import write_revision

_USER_FIELDS = (
    "username", "display_name", "role", "owner_scope", "pool_ids", "team_ids",
    "phone", "hired_on", "note", "is_active", "deactivated_on", "handover_user_id", "handover_note",
)


def public_user(user: User) -> dict:
    return {
        "revision": write_revision(user.id, user_snapshot(user)),
        "id": user.id, "username": user.username, "employee_code": user.employee_code, "display_name": user.display_name,
        "role": user.role, "owner_scope": user.owner_scope, "phone": user.phone,
        "pool_ids": user.pool_ids or [], "team_ids": user.team_ids or [],
        "is_active": user.is_active, "must_change_password": user.must_change_password,
        "hired_on": user.hired_on.isoformat() if user.hired_on else None,
        "deactivated_on": user.deactivated_on.isoformat() if user.deactivated_on else None,
        "handover_user_id": user.handover_user_id, "handover_note": user.handover_note,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def user_snapshot(user: User) -> dict[str, object]:
    snapshot = {field: getattr(user, field) for field in _USER_FIELDS}
    if user.hired_on is not None:
        snapshot["hired_on"] = user.hired_on.isoformat()
    if user.deactivated_on is not None:
        snapshot["deactivated_on"] = user.deactivated_on.isoformat()
    return snapshot
