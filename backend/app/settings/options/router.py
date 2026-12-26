"""选项词典管理接口。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import (
    PERM_OPTION_SET_MANAGE,
    CurrentUser,
)
from app.settings.auth.session import require_permissions
from app.settings.options import schemas
from . import writes


router = APIRouter(tags=["option-sets"])

_write_access = require_permissions(PERM_OPTION_SET_MANAGE, "option-set.ai", "option-set.customer",
                                    "option-set.studio", "option-set.reminders", require_all=False)


@router.post("/option-sets", response_model=schemas.OptionSetOut, status_code=status.HTTP_201_CREATED)
def create_option_set(
    payload: schemas.OptionSetCreate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> schemas.OptionSetOut:
    return writes.create_option_set(payload, db, user)


@router.put("/option-sets/{code}", response_model=schemas.OptionSetOut)
def update_option_set(
    code: str,
    payload: schemas.OptionSetUpdate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> schemas.OptionSetOut:
    return writes.update_option_set(code, payload, db, user)


@router.post("/option-sets/{code}/items", response_model=schemas.OptionSetOut, status_code=status.HTTP_201_CREATED)
def create_option_item(
    code: str,
    payload: schemas.OptionItemCreate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> schemas.OptionSetOut:
    return writes.create_option_item(code, payload, db, user)


@router.delete("/option-sets/{code}", status_code=204, response_model=None)
def delete_option_set(
    code: str,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _write_access,
) -> Response:
    writes.delete_option_set(code, db, user)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
