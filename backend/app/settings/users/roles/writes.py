"""角色生命周期写入、并发版本复核与审计。"""
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.security import ADMIN_ROLES, ROLE_PERMISSIONS, SYSTEM_ROLE_LABELS, CurrentUser, stored_grants
from app.core.write_revision import check_revision
from app.domain.enums import AuditAction
from app.domain.users import CustomRole, User
from app.settings.users.lead_access import release_inaccessible_followups
from app.shared.audit import record_audit
from .authorization import authorize_write, validate_role
from .reads import role_counts, role_data
from .schemas import RoleInput, RoleOut, RoleStatus


def _assert_name_available(db: Session, name: str, *, exclude_code: str | None = None) -> None:
    records = {role.code: role for role in db.scalars(select(CustomRole))}
    used = [(role_data(role)["name"]) for code, role in records.items() if code != exclude_code and not role.is_deleted]
    used.extend(label for code, label in SYSTEM_ROLE_LABELS.items() if code != exclude_code and code not in records)
    used.extend(code for code in SYSTEM_ROLE_LABELS if code != exclude_code and (code not in records or not records[code].is_deleted))
    if any(existing.strip().casefold() == name.casefold() for existing in used):
        raise Validation("角色名称已存在")


def create_role(payload: RoleInput, actor: CurrentUser, db: Session) -> dict:
    authorize_write(db, actor, "role.create", payload=payload)
    name, permissions = validate_role(payload)
    _assert_name_available(db, name)
    role = CustomRole(code="CUSTOM_" + uuid4().hex[:24].upper(), name=name, permissions=permissions)
    db.add(role)
    db.flush()
    result = role_data(role)
    record_audit(db, action=AuditAction.ROLE_CREATE, entity_type="role", entity_id=role.code, actor=actor.username, after=result)
    return result


def update_role(code: str, payload: RoleInput, actor: CurrentUser, db: Session) -> dict:
    authorize_write(db, actor, "role.manage", code, payload)
    if code in ADMIN_ROLES:
        raise Validation("系统管理员角色不可修改")
    role = db.get(CustomRole, code, populate_existing=True)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在或不可修改")
    name, permissions = validate_role(payload)
    _assert_name_available(db, name, exclude_code=code)
    before = role_data(role) if role else {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    check_revision(payload.expected_revision, RoleOut.model_validate(before).revision, "角色权限")
    if role is None:
        role = CustomRole(code=code, name=name, permissions=permissions, is_active=True)
        db.add(role)
    role.name, role.permissions = name, permissions
    db.flush()
    result = role_data(role)
    if (set(before["permissions"]) - set(result["permissions"])) & {"lead.read", "lead.update"}:
        release_inaccessible_followups(db, db.scalars(select(User).where(User.role == code)), actor=actor.username)
    record_audit(db, action=AuditAction.ROLE_UPDATE, entity_type="role", entity_id=code, actor=actor.username, before=before, after=result)
    return result


def set_role_status(code: str, payload: RoleStatus, actor: CurrentUser, db: Session) -> dict:
    authorize_write(db, actor, "role.status", code)
    if code in ADMIN_ROLES:
        raise Validation("系统管理员角色不可停用")
    role = db.get(CustomRole, code, populate_existing=True)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在")
    before = role_data(role) if role else {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    check_revision(payload.expected_revision, RoleOut.model_validate(before).revision, "角色权限")
    if role is None:
        role = CustomRole(code=code, name=code, permissions=stored_grants(ROLE_PERMISSIONS[code]), is_active=True)
        db.add(role)
    role.is_active = payload.is_active
    db.flush()
    result = role_data(role)
    if before["is_active"] and not role.is_active:
        release_inaccessible_followups(db, db.scalars(select(User).where(User.role == code)), actor=actor.username)
    record_audit(db, action=AuditAction.ROLE_STATUS_CHANGE, entity_type="role", entity_id=code, actor=actor.username, before=before, after=result)
    return result


def delete_role(code: str, expected_revision: str | None, actor: CurrentUser, db: Session) -> dict:
    authorize_write(db, actor, "role.delete", code)
    if code in ADMIN_ROLES:
        raise Validation("系统管理员角色不可删除")
    role = db.get(CustomRole, code, populate_existing=True)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在")
    if role_counts(db, code):
        raise Validation("角色仍有用户使用，请先调整用户角色")
    before = role_data(role) if role else {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    check_revision(expected_revision, RoleOut.model_validate(before).revision, "角色权限")
    if code in ROLE_PERMISSIONS:
        tombstone_name = "__deleted__" + uuid4().hex
        if role is None:
            role = CustomRole(code=code, name=tombstone_name, permissions=stored_grants(ROLE_PERMISSIONS[code]), is_active=False, is_deleted=True)
            db.add(role)
        else:
            role.name = tombstone_name
            role.is_active = False
            role.is_deleted = True
    else:
        db.delete(role)
    db.flush()
    record_audit(db, action=AuditAction.ROLE_DELETE, entity_type="role", entity_id=code, actor=actor.username, before=before)
    return {"ok": True}
