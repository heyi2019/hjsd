from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import AuthError, NotFound, PermissionDenied, Validation
from app.core.security import (
    CAPITAL_PERMISSIONS, PERM_INSTALLMENT_READ, PERM_ORDER_UPDATE,
    PERM_RECONCILIATION_CREATE, PERM_RECONCILIATION_CALIBRATE, PERM_RECONCILIATION_RESOLVE,
    PERM_LEAD_CREATE, PERM_LEAD_UPDATE, PERM_LEAD_CLOSE, PERM_LEAD_CONVERT,
    PERM_STUDIO_CREATE, PERM_STUDIO_UPDATE, PERM_DEPOSIT_POST, PERM_DEPOSIT_UPDATE,
    PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, PERM_DEPOSIT_RELEASE, PERM_DEPOSIT_LOSS, PERM_INVENTORY_SALE, PERM_ORDER_EVENT_POST,
    PERM_FINANCE_ORDER_EVENT_POST, PERM_TRANSFER_POST, PERM_ORDER_CREATE, PERM_REPORT_READ, PERM_USER_UPDATE, PERM_USER_RESET_PASSWORD, CurrentUser,
)
from app.domain.users import User
from app.settings.auth import credentials
from app.settings.auth.account_output import public_user
from app.settings.auth.schemas import OkOut, PublicUserOut
from app.settings.auth.session import get_current_user, role_for_delegation_check
from app.settings.auth.team_context import resolve_team_id
from app.settings.auth.team_grants import restrict_team_grants
from app.settings.users.members import writes as user_writes
from app.settings.users._validation import protect_capital_account
from app.settings.users._validation import can_change_status, check_account_creation, delegated_user_access
from app.settings.users.members.schemas import EmployeeOption, PasswordResetRequest, UserAccessPreviewOut, UserCreate, UserUpdate

router = APIRouter(prefix="/users", tags=["users"])


@router.get("", response_model=list[PublicUserOut])
def list_users(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[PublicUserOut]:
    if not actor.is_admin and not actor.has_any((PERM_USER_UPDATE, PERM_USER_RESET_PASSWORD, "user.manage", "user.status")):
        raise PermissionDenied("当前角色无权管理用户")
    users = db.scalars(select(User).order_by(User.id)).all()
    if actor.is_admin:
        return [public_user(item) for item in users]
    result = []
    for item in users:
        edit, reset = delegated_user_access(db, actor, item)
        status = can_change_status(db, actor, item)
        if edit or reset or status:
            result.append({**_delegated_output(item, reset), "can_change_status": status})
    return result


@router.get("/{user_id}/access-preview", response_model=UserAccessPreviewOut)
def preview_access(user_id: int, actor: CurrentUser = Depends(get_current_user),
                   db: Session = Depends(get_db)) -> UserAccessPreviewOut:
    """只读比对角色和工作室授权，不签发或切换令牌。"""
    if not actor.is_admin:
        raise PermissionDenied("仅管理员可检测员工权限")
    user = db.get(User, user_id)
    if user is None:
        raise NotFound("账号不存在")
    if not user.is_active:
        raise Validation("账号已停用，请刷新人员列表")
    try:
        role = role_for_delegation_check(user, db)
    except AuthError as exc:
        raise Validation("角色已停用或不存在，请核对角色配置") from exc
    if not actor.is_super_admin and (role.is_super_admin or CAPITAL_PERMISSIONS.intersection(role.permissions)):
        raise PermissionDenied("仅超级管理员可检测资金授权账号")
    effective = restrict_team_grants(role, db, lock=False)
    try:
        team_id = resolve_team_id(db, effective, str(actor.active_team_id) if effective.is_super_admin and actor.active_team_id else None)
    except PermissionDenied as exc:
        raise Validation(exc.message) from exc
    return UserAccessPreviewOut(team_id=team_id, same_team=actor.active_team_id == team_id,
                                revision=public_user(user)["revision"], role_permissions=sorted(role.permissions),
                                permissions=sorted(effective.permissions))


def _delegated_output(item: User, reset: bool) -> dict:
    return {"revision": public_user(item)["revision"], "id": item.id, "username": item.username, "display_name": item.display_name,
            "role": item.role, "is_active": item.is_active, "can_reset_password": reset}


def _check_delegated_write(db: Session, actor: CurrentUser, user_id: int, *, reset: bool) -> bool:
    target = db.get(User, user_id, with_for_update=True, populate_existing=True)
    edit, can_reset = delegated_user_access(db, actor, target) if target else (False, False)
    if not (can_reset if reset else edit):
        raise PermissionDenied("当前角色无权操作该用户")
    return can_reset


@router.get("/options", response_model=list[EmployeeOption])
def list_employee_options(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[EmployeeOption]:
    """只提供业务、资金、报表或需求经办所需的在职员工选项。"""
    installment_editor = actor.has(PERM_ORDER_UPDATE) and actor.has(PERM_INSTALLMENT_READ)
    payroll_reader = actor.has(PERM_PAYROLL_READ) and actor.has(PERM_PAYROLL_READ_ALL)
    if not installment_editor and not payroll_reader and not actor.has_any((PERM_ORDER_CREATE, PERM_REPORT_READ, PERM_LEAD_CREATE, PERM_LEAD_UPDATE,
                          PERM_LEAD_CLOSE, PERM_LEAD_CONVERT, PERM_STUDIO_CREATE, PERM_STUDIO_UPDATE,
                          "studio.invest", "studio.withdraw", PERM_DEPOSIT_POST, PERM_DEPOSIT_UPDATE, PERM_DEPOSIT_RELEASE, PERM_DEPOSIT_LOSS,
                          PERM_INVENTORY_SALE, PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST, PERM_TRANSFER_POST,
                          PERM_RECONCILIATION_CREATE, PERM_RECONCILIATION_CALIBRATE, PERM_RECONCILIATION_RESOLVE,
                          "deposit.post.studio", "deposit.update.studio", "deposit.release.studio", "deposit.loss.studio",
                          "installment.pay", "installment.settle", "installment.recover", "installment.default", "installment.waive", "installment.extend")):
        raise PermissionDenied("无权选择操作人")
    return [EmployeeOption.model_validate(item, from_attributes=True) for item in
            db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id))]


@router.post("", response_model=PublicUserOut, status_code=201)
def create_user(payload: UserCreate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> PublicUserOut:
    check_account_creation(db, actor, payload)
    item = user_writes.create_user(
        db,
        username=payload.username,
        display_name=payload.display_name,
        password=payload.password,
        role=payload.role,
        owner_scope=payload.owner_scope,
        pool_ids=payload.pool_ids,
        team_ids=payload.team_ids,
        phone=payload.phone,
        note=payload.note,
        actor=actor.username,
    )
    return public_user(item)


@router.patch("/{user_id}", response_model=PublicUserOut)
def update_user(user_id: int, payload: UserUpdate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> PublicUserOut:
    protect_capital_account(db, actor, target_id=user_id, role=payload.role)
    can_reset = False
    if not actor.is_admin:
        if payload.model_fields_set - {"expected_revision"} == {"is_active"}:
            target = db.get(User, user_id, with_for_update=True, populate_existing=True)
            if not target or not can_change_status(db, actor, target):
                raise PermissionDenied("没有启停该账号的权限")
        elif payload.model_fields_set - {"expected_revision"} != {"display_name"}:
            raise PermissionDenied("授权编辑仅允许修改显示名称")
        else:
            can_reset = _check_delegated_write(db, actor, user_id, reset=False)
    item = user_writes.update_user(
        db,
        user_id,
        changes=payload.model_dump(exclude_unset=True, exclude={"expected_revision", "handovers"}),
        handovers=payload.handovers,
        delegated=not actor.is_admin,
        expected_revision=payload.expected_revision,
        actor=actor.username,
    )
    return public_user(item) if actor.is_admin else _delegated_output(item, can_reset)


@router.post("/{user_id}/reset-password", response_model=OkOut)
def reset_password(user_id: int, payload: PasswordResetRequest, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> OkOut:
    protect_capital_account(db, actor, target_id=user_id)
    if not actor.is_admin:
        _check_delegated_write(db, actor, user_id, reset=True)
    credentials.reset_password(db, user_id, password=payload.password, actor=actor.username)
    return {"ok": True}


