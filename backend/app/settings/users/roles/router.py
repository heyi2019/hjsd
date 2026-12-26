"""角色与权限接口。"""
from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser
from app.settings.auth.schemas import OkOut
from app.settings.auth.session import get_current_user
from . import reads, writes
from .schemas import RoleInput, RoleOut, RoleStatus

router = APIRouter(prefix="/roles", tags=["roles"])


@router.get("", response_model=list[RoleOut])
def list_roles(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    return reads.list_roles(actor, db)


@router.post("", status_code=201, response_model=RoleOut)
def create_role(payload: RoleInput, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return writes.create_role(payload, actor, db)


@router.put("/{code}", response_model=RoleOut)
def update_role(code: str, payload: RoleInput, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return writes.update_role(code, payload, actor, db)


@router.patch("/{code}/status", response_model=RoleOut)
def set_role_status(code: str, payload: RoleStatus, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return writes.set_role_status(code, payload, actor, db)


@router.delete("/{code}", response_model=OkOut)
def delete_role(code: str, expected_revision: str | None = Header(default=None, alias="If-Match"), actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return writes.delete_role(code, expected_revision, actor, db)
