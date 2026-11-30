from app.core.errors import PermissionDenied
from app.core.security import CurrentUser
from app.domain.users import User


def _public(user: User) -> dict:
    return {
        "id": user.id, "username": user.username, "employee_code": user.employee_code, "display_name": user.display_name,
        "role": user.role, "owner_scope": user.owner_scope, "phone": user.phone,
        "pool_ids": user.pool_ids or [], "team_ids": user.team_ids or [],
        "is_active": user.is_active, "must_change_password": user.must_change_password,
        "hired_on": user.hired_on.isoformat() if user.hired_on else None,
        "deactivated_on": user.deactivated_on.isoformat() if user.deactivated_on else None,
        "handover_user_id": user.handover_user_id, "handover_note": user.handover_note,
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def _admin(actor: CurrentUser) -> None:
    if not actor.is_admin:
        raise PermissionDenied("仅系统管理员可管理用户")


