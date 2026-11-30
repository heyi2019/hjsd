"""业务字典与自定义字典接口。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import PERM_FIELD_DEFINITION_MANAGE, PERM_OPTION_SET_MANAGE, CurrentUser
from app.settings.auth.session import get_current_user, require_permissions
from app.settings.options import schemas
from app.settings.options.business_dictionary import (
    get_business_dictionary as load_business_dictionary,
    update_business_dictionary as save_business_dictionary,
)
from app.settings.options.custom_dictionaries import (
    create_custom_dictionary, delete_custom_dictionary, list_custom_dictionaries,
)

router = APIRouter(tags=["option-sets"])
_read_access = Depends(get_current_user)
_write_access = require_permissions(PERM_OPTION_SET_MANAGE)
_custom_write_access = require_permissions(PERM_OPTION_SET_MANAGE, PERM_FIELD_DEFINITION_MANAGE)


@router.get("/business-dictionary", response_model=schemas.BusinessDictionaryOut)
def get_business_dictionary(db: Annotated[Session, Depends(get_db)], user: CurrentUser = _read_access) -> schemas.BusinessDictionaryOut:
    del user
    return schemas.BusinessDictionaryOut.model_validate(load_business_dictionary(db))


@router.put("/business-dictionary", response_model=schemas.BusinessDictionaryOut)
def update_business_dictionary(payload: schemas.BusinessDictionaryUpdate, db: Annotated[Session, Depends(get_db)], user: CurrentUser = _write_access) -> schemas.BusinessDictionaryOut:
    return schemas.BusinessDictionaryOut.model_validate(save_business_dictionary(
        db, overrides=payload.overrides, expected_revision=payload.expected_revision, actor=user.username,
    ))

@router.get("/custom-dictionaries", response_model=schemas.CustomDictionaryCatalog)
def get_custom_dictionaries(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _read_access,
) -> schemas.CustomDictionaryCatalog:
    del user
    return schemas.CustomDictionaryCatalog.model_validate(list_custom_dictionaries(db))


@router.post("/custom-dictionaries", response_model=schemas.CustomDictionaryOut, status_code=status.HTTP_201_CREATED)
def add_custom_dictionary(
    payload: schemas.CustomDictionaryCreate,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _custom_write_access,
) -> schemas.CustomDictionaryOut:
    return schemas.CustomDictionaryOut.model_validate(create_custom_dictionary(
        db, field_id=payload.field_id, label=payload.label, actor=user.username,
    ))


@router.delete("/custom-dictionaries/{field_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_custom_dictionary(
    field_id: int,
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = _custom_write_access,
) -> Response:
    delete_custom_dictionary(db, field_id=field_id, actor=user.username)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
