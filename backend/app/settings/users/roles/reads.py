"""角色展示、可见范围及全局引用计数。"""
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import PermissionDenied
from app.core.security import ADMIN_ROLES, ROLE_PERMISSIONS, SYSTEM_ROLE_LABELS, CurrentUser, configured_role_name, effective_grants
from app.domain.users import CustomRole, User
from app.settings.users._validation import can_delegate_role


def role_data(role: CustomRole) -> dict:
    name = configured_role_name(role.code, role.name)
    return {"code": role.code, "name": name, "permissions": sorted(effective_grants(role.permissions)), "system": role.code in ROLE_PERMISSIONS, "is_active": role.is_active}


def role_counts(db: Session, code: str | None = None) -> dict[str, int]:
    """角色全局共享。仅聚合引用数，不受当前工作室或员工启停过滤，不读取人员明细。"""
    role = User.__table__.c.role
    query = select(role, func.count()).group_by(role)
    if code is not None:
        query = query.where(role == code)
    return dict(db.execute(query).all())


def list_roles(actor: CurrentUser, db: Session) -> list[dict]:
    if not actor.has_any(("role.manage", "role.create", "role.status", "role.delete", "user.manage")):
        raise PermissionDenied("无权查看角色")
    records = {role.code: role for role in db.scalars(select(CustomRole).order_by(CustomRole.name))}
    builtins = [role_data(records[code]) if code in records and code not in ADMIN_ROLES else
                {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(permissions), "system": True, "is_active": True}
                for code, permissions in ROLE_PERMISSIONS.items() if code not in records or not records[code].is_deleted or code in ADMIN_ROLES]
    roles = builtins + [role_data(role) for code, role in records.items() if code not in ROLE_PERMISSIONS and not role.is_deleted]
    counts = role_counts(db)
    if not actor.is_admin:
        roles = [role for role in roles if can_delegate_role(actor, role["code"], set(role["permissions"])) and (
            (actor.has("user.manage") and role["is_active"]) or
            (actor.has_any(("role.manage", "role.create", "role.status", "role.delete")) and not role["system"] and not counts.get(role["code"]))
        )]
    return [{**role, "user_count": counts.get(role["code"], 0)} for role in roles]
