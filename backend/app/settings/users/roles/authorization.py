"""角色维护的授权边界与权限依赖校验。"""
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import PermissionDenied, Validation
from app.core.security import (
    ALL_PERMISSIONS, CAPITAL_PERMISSIONS, ROLE_PERMISSIONS, CurrentUser, effective_grants, stored_grants,
)
from app.domain.users import CustomRole
from app.settings.users._validation import can_delegate_role
from .reads import role_counts
from .schemas import RoleInput


def _lock_roles(db: Session) -> None:
    db.execute(select(func.pg_advisory_xact_lock(1212831575, 4)))


def authorize_write(db: Session, actor: CurrentUser, permission: str, code: str | None = None, payload: RoleInput | None = None) -> None:
    if not actor.has(permission):
        raise PermissionDenied("无权维护角色")
    _lock_roles(db)
    if not actor.is_super_admin:
        existing = db.get(CustomRole, code, populate_existing=True) if code else None
        if ((payload and CAPITAL_PERMISSIONS.intersection(payload.permissions))
                or (existing and CAPITAL_PERMISSIONS.intersection(existing.permissions))):
            raise PermissionDenied("仅超级管理员可维护投资款或利润提取授权")
    if actor.is_admin:
        return
    if payload and not can_delegate_role(actor, code or "", set(payload.permissions)):
        raise PermissionDenied("不能授予本人没有的权限或转授组织管理权限")
    if code:
        role = db.get(CustomRole, code, populate_existing=True)
        if (code in ROLE_PERMISSIONS or not role or not can_delegate_role(actor, code, effective_grants(role.permissions))
                or role_counts(db, code)):
            raise PermissionDenied("仅能维护范围内尚未分配的自定义角色")


def validate_role(payload: RoleInput) -> tuple[str, list[str]]:
    name = payload.name.strip()
    if not name:
        raise Validation("角色名称不能为空")
    if set(payload.permissions) - ALL_PERMISSIONS:
        raise Validation("存在无效权限")
    if "customer.contact.export" in payload.permissions and "customer.export" not in payload.permissions:
        raise Validation("customer.contact.export 需要 customer.export")
    required = {
        "customer.contact.read": "customer.read", "customer.contact.export": "customer.contact.read",
        "order.password.read": "order.read", "order.export": "order.read", "inventory.export": "inventory.read",
        "wechat.read.team": "wechat.read", "wechat.read.all": "wechat.read",
    }
    for code, dependency in required.items():
        if code in payload.permissions and dependency not in payload.permissions:
            raise Validation(f"{code} 需要 {dependency}")
    return name, stored_grants(payload.permissions)
