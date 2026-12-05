"""业务字典说明接口。"""
from typing import Annotated

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import PERM_OPTION_SET_MANAGE, CurrentUser
from app.settings.auth.session import get_current_user, require_permissions
from app.settings.options import schemas
from app.settings.options.business_dictionary import (
    get_business_dictionary as load_business_dictionary,
    update_business_dictionary as save_business_dictionary,
)
router = APIRouter(tags=["option-sets"])
_read_access = Depends(get_current_user)
_write_access = require_permissions(PERM_OPTION_SET_MANAGE)


@router.get("/business-dictionary", response_model=schemas.BusinessDictionaryOut)
def get_business_dictionary(db: Annotated[Session, Depends(get_db)], user: CurrentUser = _read_access) -> schemas.BusinessDictionaryOut:
    del user
    return schemas.BusinessDictionaryOut.model_validate(load_business_dictionary(db))


@router.put("/business-dictionary", response_model=schemas.BusinessDictionaryOut)
def update_business_dictionary(payload: schemas.BusinessDictionaryUpdate, db: Annotated[Session, Depends(get_db)], user: CurrentUser = _write_access) -> schemas.BusinessDictionaryOut:
    return schemas.BusinessDictionaryOut.model_validate(save_business_dictionary(
        db, overrides=payload.overrides, expected_revision=payload.expected_revision, actor=user.username,
    ))
