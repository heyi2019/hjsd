"""角色与权限维护。"""
from uuid import uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.schemas import RequestModel
from app.core.security import ALL_PERMISSIONS, PERM_USER_MANAGE, ROLE_ADMIN, ROLE_PERMISSIONS, SYSTEM_ROLE_LABELS, CurrentUser, configured_role_name
from app.domain.users import CustomRole, User
from app.domain.enums import AuditAction
from app.settings.auth.session import get_current_user
from app.settings.users.presentation import _admin
from app.settings.users.schemas import OkOut
from app.shared.audit import record_audit

router = APIRouter(prefix="/roles", tags=["roles"])


class RoleInput(RequestModel):
    name: str = Field(min_length=1, max_length=128)
    permissions: list[str] = Field(default_factory=list)


class RoleOut(BaseModel):
    code: str
    name: str
    permissions: list[str]
    system: bool
    is_active: bool = True
    user_count: int = 0


class RoleStatus(RequestModel):
    is_active: bool


def _data(role: CustomRole) -> dict:
    name = configured_role_name(role.code, role.name)
    return {"code": role.code, "name": name, "permissions": role.permissions, "system": role.code in ROLE_PERMISSIONS, "is_active": role.is_active}


def _lock_roles(db: Session) -> None:
    db.execute(select(func.pg_advisory_xact_lock(1212831575, 4)))


def _validate(payload: RoleInput) -> tuple[str, list[str]]:
    name = payload.name.strip()
    if not name:
        raise Validation("角色名称不能为空")
    if set(payload.permissions) - (ALL_PERMISSIONS - {PERM_USER_MANAGE}):
        raise Validation("存在无效权限")
    return name, sorted(set(payload.permissions))


def _assert_name_available(db: Session, name: str, *, exclude_code: str | None = None) -> None:
    records = {role.code: role for role in db.scalars(select(CustomRole))}
    used = [(_data(role)["name"]) for code, role in records.items() if code != exclude_code and not role.is_deleted]
    used.extend(label for code, label in SYSTEM_ROLE_LABELS.items() if code != exclude_code and code not in records)
    used.extend(code for code in SYSTEM_ROLE_LABELS if code != exclude_code and (code not in records or not records[code].is_deleted))
    if any(existing.strip().casefold() == name.casefold() for existing in used):
        raise Validation("角色名称已存在")


@router.get("", response_model=list[RoleOut])
def list_roles(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    _admin(actor)
    records = {role.code: role for role in db.scalars(select(CustomRole).order_by(CustomRole.name))}
    builtins = [_data(records[code]) if code in records and code != ROLE_ADMIN else
                {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(permissions), "system": True, "is_active": True}
                for code, permissions in ROLE_PERMISSIONS.items() if code not in records or not records[code].is_deleted or code == ROLE_ADMIN]
    roles = builtins + [_data(role) for code, role in records.items() if code not in ROLE_PERMISSIONS and not role.is_deleted]
    counts = dict(db.execute(select(User.role, func.count(User.id)).group_by(User.role)).all())
    return [{**role, "user_count": counts.get(role["code"], 0)} for role in roles]


@router.post("", status_code=201, response_model=RoleOut)
def create_role(payload: RoleInput, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _admin(actor)
    name, permissions = _validate(payload)
    _lock_roles(db)
    _assert_name_available(db, name)
    role = CustomRole(code="CUSTOM_" + uuid4().hex[:24].upper(), name=name, permissions=permissions)
    db.add(role)
    db.flush()
    result = _data(role)
    record_audit(db, action=AuditAction.ROLE_CREATE, entity_type="role", entity_id=role.code, actor=actor.username, after=result)
    return result


@router.put("/{code}", response_model=RoleOut)
def update_role(code: str, payload: RoleInput, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _admin(actor)
    if code == ROLE_ADMIN:
        raise Validation("系统管理员角色不可修改")
    _lock_roles(db)
    role = db.get(CustomRole, code)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在或不可修改")
    name, permissions = _validate(payload)
    _assert_name_available(db, name, exclude_code=code)
    before = _data(role) if role else {"code": code, "name": code, "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    if role is None:
        role = CustomRole(code=code, name=name, permissions=permissions, is_active=True)
        db.add(role)
    role.name, role.permissions = name, permissions
    db.flush()
    result = _data(role)
    record_audit(db, action=AuditAction.ROLE_UPDATE, entity_type="role", entity_id=code, actor=actor.username, before=before, after=result)
    return result


@router.patch("/{code}/status", response_model=RoleOut)
def set_role_status(code: str, payload: RoleStatus, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _admin(actor)
    if code == ROLE_ADMIN:
        raise Validation("系统管理员角色不可停用")
    _lock_roles(db)
    role = db.get(CustomRole, code)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在")
    before = _data(role) if role else {"code": code, "name": code, "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    if role is None:
        role = CustomRole(code=code, name=code, permissions=sorted(ROLE_PERMISSIONS[code]), is_active=True)
        db.add(role)
    role.is_active = payload.is_active
    db.flush()
    result = _data(role)
    record_audit(db, action=AuditAction.ROLE_STATUS_CHANGE, entity_type="role", entity_id=code, actor=actor.username, before=before, after=result)
    return result


@router.delete("/{code}", response_model=OkOut)
def delete_role(code: str, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _admin(actor)
    if code == ROLE_ADMIN:
        raise Validation("系统管理员角色不可删除")
    _lock_roles(db)
    role = db.get(CustomRole, code)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在")
    if db.scalar(select(User.id).where(User.role == code).limit(1)) is not None:
        raise Validation("角色仍有用户使用，请先调整用户角色")
    before = _data(role) if role else {"code": code, "name": code, "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    if code in ROLE_PERMISSIONS:
        tombstone_name = "__deleted__" + uuid4().hex
        if role is None:
            role = CustomRole(code=code, name=tombstone_name, permissions=sorted(ROLE_PERMISSIONS[code]), is_active=False, is_deleted=True)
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
