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
    dependencies = (
        ("customer.contact.export", "customer.export", "导出客户联系方式需要同时允许导出客户"),
        ("customer.contact.read", "customer.read", "查看客户联系方式需要同时允许查看客户"),
        ("customer.contact.export", "customer.contact.read", "导出客户联系方式需要同时允许查看客户联系方式"),
        ("order.password.read", "order.read", "查看游戏密码需要同时允许查看订单台账"),
        ("order.export", "order.read", "导出订单台账需要同时允许查看订单台账"),
        ("inventory.export", "inventory.read", "导出库存台账需要同时允许查看库存台账"),
        ("wechat.read.team", "wechat.read", "查看团队微信会话需要同时允许查看微信聊天"),
        ("wechat.read.all", "wechat.read", "查看全部微信会话需要同时允许查看微信聊天"),
    )
    for code, dependency, message in dependencies:
        if code in payload.permissions and dependency not in payload.permissions:
            raise Validation(message)
    return name, stored_grants(payload.permissions)
