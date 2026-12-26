"""角色与权限维护。"""
from uuid import uuid4

from fastapi import APIRouter, Depends, Header
from app.core.write_revision import check_revision, write_revision
from pydantic import computed_field, BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied, Validation
from app.core.schemas import RequestModel
from app.core.security import ALL_PERMISSIONS, ADMIN_ROLES, CAPITAL_PERMISSIONS, ROLE_PERMISSIONS, SYSTEM_ROLE_LABELS, CurrentUser, configured_role_name, effective_grants, stored_grants
from app.domain.users import CustomRole, User
from app.settings.users.lead_access import release_inaccessible_followups
from app.domain.enums import AuditAction
from app.settings.auth.schemas import OkOut
from app.settings.auth.session import get_current_user
from app.settings.users._validation import can_delegate_role
from app.shared.audit import record_audit

router = APIRouter(prefix="/roles", tags=["roles"])


class RoleInput(RequestModel):
    expected_revision: str | None = None
    name: str = Field(min_length=1, max_length=128)
    permissions: list[str] = Field(default_factory=list)


class RoleOut(BaseModel):
    @computed_field
    @property
    def revision(self) -> str:
        return write_revision(self.code, self.name, sorted(self.permissions), self.is_active)

    code: str
    name: str
    permissions: list[str]
    system: bool
    is_active: bool = True
    user_count: int = 0


class RoleStatus(RequestModel):
    expected_revision: str | None = None
    is_active: bool


def _data(role: CustomRole) -> dict:
    name = configured_role_name(role.code, role.name)
    return {"code": role.code, "name": name, "permissions": sorted(effective_grants(role.permissions)), "system": role.code in ROLE_PERMISSIONS, "is_active": role.is_active}


def _lock_roles(db: Session) -> None:
    db.execute(select(func.pg_advisory_xact_lock(1212831575, 4)))


def _role_counts(db: Session, code: str | None = None) -> dict[str, int]:
    """角色全局共享。仅聚合引用数，不受当前工作室或员工启停过滤，不读取人员明细。"""
    role = User.__table__.c.role
    query = select(role, func.count()).group_by(role)
    if code is not None:
        query = query.where(role == code)
    return dict(db.execute(query).all())


def _authorize_write(db: Session, actor: CurrentUser, permission: str, code: str | None = None, payload: RoleInput | None = None) -> None:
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
                or _role_counts(db, code)):
            raise PermissionDenied("仅能维护范围内尚未分配的自定义角色")


def _validate(payload: RoleInput) -> tuple[str, list[str]]:
    name = payload.name.strip()
    if not name:
        raise Validation("角色名称不能为空")
    if set(payload.permissions) - ALL_PERMISSIONS:
        raise Validation("存在无效权限")
    required = {
        "order.export": "order.read", "inventory.export": "inventory.read",
        "wechat.read.team": "wechat.read", "wechat.read.all": "wechat.read",
    }
    for code, dependency in required.items():
        if code in payload.permissions and dependency not in payload.permissions:
            raise Validation(f"{code} 需要 {dependency}")
    return name, stored_grants(payload.permissions)


def _assert_name_available(db: Session, name: str, *, exclude_code: str | None = None) -> None:
    records = {role.code: role for role in db.scalars(select(CustomRole))}
    used = [(_data(role)["name"]) for code, role in records.items() if code != exclude_code and not role.is_deleted]
    used.extend(label for code, label in SYSTEM_ROLE_LABELS.items() if code != exclude_code and code not in records)
    used.extend(code for code in SYSTEM_ROLE_LABELS if code != exclude_code and (code not in records or not records[code].is_deleted))
    if any(existing.strip().casefold() == name.casefold() for existing in used):
        raise Validation("角色名称已存在")


@router.get("", response_model=list[RoleOut])
def list_roles(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    if not actor.has_any(("role.manage", "role.create", "role.status", "role.delete", "user.manage")):
        raise PermissionDenied("无权查看角色")
    records = {role.code: role for role in db.scalars(select(CustomRole).order_by(CustomRole.name))}
    builtins = [_data(records[code]) if code in records and code not in ADMIN_ROLES else
                {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(permissions), "system": True, "is_active": True}
                for code, permissions in ROLE_PERMISSIONS.items() if code not in records or not records[code].is_deleted or code in ADMIN_ROLES]
    roles = builtins + [_data(role) for code, role in records.items() if code not in ROLE_PERMISSIONS and not role.is_deleted]
    counts = _role_counts(db)
    if not actor.is_admin:
        roles = [role for role in roles if can_delegate_role(actor, role["code"], set(role["permissions"])) and (
            (actor.has("user.manage") and role["is_active"]) or
            (actor.has_any(("role.manage", "role.create", "role.status", "role.delete")) and not role["system"] and not counts.get(role["code"]))
        )]
    return [{**role, "user_count": counts.get(role["code"], 0)} for role in roles]


@router.post("", status_code=201, response_model=RoleOut)
def create_role(payload: RoleInput, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _authorize_write(db, actor, "role.create", payload=payload)
    name, permissions = _validate(payload)
    _assert_name_available(db, name)
    role = CustomRole(code="CUSTOM_" + uuid4().hex[:24].upper(), name=name, permissions=permissions)
    db.add(role)
    db.flush()
    result = _data(role)
    record_audit(db, action=AuditAction.ROLE_CREATE, entity_type="role", entity_id=role.code, actor=actor.username, after=result)
    return result


@router.put("/{code}", response_model=RoleOut)
def update_role(code: str, payload: RoleInput, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _authorize_write(db, actor, "role.manage", code, payload)
    if code in ADMIN_ROLES:
        raise Validation("系统管理员角色不可修改")
    role = db.get(CustomRole, code, populate_existing=True)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在或不可修改")
    name, permissions = _validate(payload)
    _assert_name_available(db, name, exclude_code=code)
    before = _data(role) if role else {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    check_revision(payload.expected_revision, RoleOut.model_validate(before).revision, "角色权限")
    if role is None:
        role = CustomRole(code=code, name=name, permissions=permissions, is_active=True)
        db.add(role)
    role.name, role.permissions = name, permissions
    db.flush()
    result = _data(role)
    if (set(before["permissions"]) - set(result["permissions"])) & {"lead.read", "lead.update"}:
        release_inaccessible_followups(db, db.scalars(select(User).where(User.role == code)), actor=actor.username)
    record_audit(db, action=AuditAction.ROLE_UPDATE, entity_type="role", entity_id=code, actor=actor.username, before=before, after=result)
    return result


@router.patch("/{code}/status", response_model=RoleOut)
def set_role_status(code: str, payload: RoleStatus, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _authorize_write(db, actor, "role.status", code)
    if code in ADMIN_ROLES:
        raise Validation("系统管理员角色不可停用")
    role = db.get(CustomRole, code, populate_existing=True)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在")
    before = _data(role) if role else {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
    check_revision(payload.expected_revision, RoleOut.model_validate(before).revision, "角色权限")
    if role is None:
        role = CustomRole(code=code, name=code, permissions=stored_grants(ROLE_PERMISSIONS[code]), is_active=True)
        db.add(role)
    role.is_active = payload.is_active
    db.flush()
    result = _data(role)
    if before["is_active"] and not role.is_active:
        release_inaccessible_followups(db, db.scalars(select(User).where(User.role == code)), actor=actor.username)
    record_audit(db, action=AuditAction.ROLE_STATUS_CHANGE, entity_type="role", entity_id=code, actor=actor.username, before=before, after=result)
    return result


@router.delete("/{code}", response_model=OkOut)
def delete_role(code: str, expected_revision: str | None = Header(default=None, alias="If-Match"), actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    _authorize_write(db, actor, "role.delete", code)
    if code in ADMIN_ROLES:
        raise Validation("系统管理员角色不可删除")
    role = db.get(CustomRole, code, populate_existing=True)
    if (role is None and code not in ROLE_PERMISSIONS) or (role is not None and role.is_deleted):
        raise Validation("角色不存在")
    if _role_counts(db, code):
        raise Validation("角色仍有用户使用，请先调整用户角色")
    before = _data(role) if role else {"code": code, "name": SYSTEM_ROLE_LABELS[code], "permissions": sorted(ROLE_PERMISSIONS[code]), "system": True, "is_active": True}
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
