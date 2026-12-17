from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import PERM_ORDER_CREATE, PERM_REPORT_READ, CurrentUser
from app.domain.users import User
from app.settings.auth import credentials
from app.settings.auth.account_output import public_user
from app.settings.auth.schemas import OkOut, PublicUserOut
from app.settings.auth.session import get_current_user
from app.settings.users import users as user_writes
from app.settings.users._validation import _admin
from app.settings.users.schemas import EmployeeOption, PasswordResetRequest, UserCreate, UserUpdate

router = APIRouter(prefix="/users", tags=["users"])


@router.get("", response_model=list[PublicUserOut])
def list_users(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[PublicUserOut]:
    _admin(actor)
    return [public_user(item) for item in db.scalars(select(User).order_by(User.id)).all()]


@router.get("/options", response_model=list[EmployeeOption])
def list_employee_options(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[EmployeeOption]:
    """建单交付操作人选择器：允许可建单员工读取在职员工花名册。"""
    if not actor.has(PERM_ORDER_CREATE) and not actor.has(PERM_REPORT_READ):
        raise PermissionDenied("无权选择交付操作人")
    return [EmployeeOption.model_validate(item, from_attributes=True) for item in
            db.scalars(select(User).where(User.is_active.is_(True)).order_by(User.id))]


@router.post("", response_model=PublicUserOut, status_code=201)
def create_user(payload: UserCreate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> PublicUserOut:
    _admin(actor)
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
    _admin(actor)
    item = user_writes.update_user(
        db,
        user_id,
        changes=payload.model_dump(exclude_unset=True),
        actor=actor.username,
    )
    return public_user(item)


@router.post("/{user_id}/reset-password", response_model=OkOut)
def reset_password(user_id: int, payload: PasswordResetRequest, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> OkOut:
    _admin(actor)
    credentials.reset_password(db, user_id, password=payload.password, actor=actor.username)
    return {"ok": True}


