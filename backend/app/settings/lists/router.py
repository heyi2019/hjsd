"""lists.router：列表列显示配置 API。

- 读：登录用户即可（各列表页要用它决定显示哪些列、什么顺序）；
- 写：field-definition.manage（与设置页「表单字段」同一权限，配置类动作收敛到一处）。
"""
from __future__ import annotations

from sqlalchemy import func, select
from app.core.write_revision import check_revision, write_revision
from fastapi import Header, APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import (
    PERM_FIELD_DEFINITION_MANAGE, PERM_LIST_COLUMN_CREATE, PERM_LIST_COLUMN_SOURCE,
    CurrentUser,
)
from app.settings.auth.session import (
    get_current_user,
    require_permissions,
)
from app.settings.lists import schemas
from app.settings.lists.services import configs, custom_columns

router = APIRouter(tags=["lists"])

manage_list_columns = require_permissions(PERM_FIELD_DEFINITION_MANAGE)


@router.get("/list-columns", response_model=list[schemas.ListScopeOut])
def list_column_configs(
    scope: str | None = None,
    db: Session = Depends(get_db),
    _user: CurrentUser = Depends(get_current_user),
) -> list[schemas.ListScopeOut]:
    """指定或全部列表的列清单与当前显示配置（列名以服务端注册表为准）。"""
    if scope is not None:
        return [schemas.ListScopeOut.model_validate(configs.get_config(db, scope))]
    return [schemas.ListScopeOut.model_validate(item) for item in configs.list_configs(db)]


@router.get("/list-columns/custom-fields", response_model=list[schemas.CustomFieldOptionOut])
def list_custom_field_options(
    db: Session = Depends(get_db),
    _user: CurrentUser = Depends(get_current_user),
) -> list[schemas.CustomFieldOptionOut]:
    """可新增为自定义列的候选：全部启用的表单自定义字段（按作用域分组）。"""
    return [
        schemas.CustomFieldOptionOut.model_validate(item)
        for item in custom_columns.list_custom_field_options(db)
    ]


def _lock_scope(scope: str, db: Session = Depends(get_db),
                expected: str | None = Header(default=None, alias="If-Match")) -> None:
    # 作用域可能尚无列配置和偏好行，先串行化相同作用域的整表保存、重置和增删列。
    key = int(write_revision("list-columns", scope)[:15], 16)
    db.execute(select(func.pg_advisory_xact_lock(key)))
    if expected is not None:
        current = schemas.ListScopeOut.model_validate(configs.get_config(db, scope))
        check_revision(expected, current.revision, "列表配置")


@router.post("/list-columns/{scope}/custom", dependencies=[Depends(_lock_scope)], response_model=schemas.ListScopeOut)
def add_custom_column(
    scope: str,
    payload: schemas.ListCustomColumnCreate,
    db: Session = Depends(get_db),
    _user: CurrentUser = require_permissions(PERM_LIST_COLUMN_CREATE),
) -> schemas.ListScopeOut:
    """为某列表新增一列（绑定表单自定义字段）；重复列返回 409。"""
    result = custom_columns.add_custom_column(
        db,
        scope,
        field_key=payload.field_key,
        source_scope=payload.source_scope,
        label=payload.label,
        actor=_user.username,
    )
    return schemas.ListScopeOut.model_validate(result)


@router.put("/list-columns/{scope}/custom/{column_key}/source", dependencies=[Depends(_lock_scope)], response_model=schemas.ListScopeOut)
def bind_custom_column_source(
    scope: str, column_key: str, payload: schemas.ListCustomColumnSource,
    db: Session = Depends(get_db), _user: CurrentUser = require_permissions(PERM_LIST_COLUMN_SOURCE),
) -> schemas.ListScopeOut:
    result = custom_columns.bind_custom_column_source(db, scope, column_key, source_scope=payload.source_scope, actor=_user.username)
    return schemas.ListScopeOut.model_validate(result)


@router.delete("/list-columns/{scope}/custom/{column_key}", dependencies=[Depends(_lock_scope)], response_model=schemas.ListScopeOut)
def remove_custom_column(
    scope: str,
    column_key: str,
    db: Session = Depends(get_db),
    _user: CurrentUser = manage_list_columns,
) -> schemas.ListScopeOut:
    """删除自定义列定义及其显示配置；内置列不受影响。"""
    result = custom_columns.remove_custom_column(db, scope, column_key, actor=_user.username)
    return schemas.ListScopeOut.model_validate(result)


@router.put("/list-columns/{scope}/view", dependencies=[Depends(_lock_scope)], response_model=schemas.ListScopeOut)
def save_list_view(
    scope: str, payload: schemas.ListViewSettings, db: Session = Depends(get_db),
    user: CurrentUser = manage_list_columns,
) -> schemas.ListScopeOut:
    result = configs.save_view(db, scope, payload.model_dump(exclude_none=True), actor=user.username)
    return schemas.ListScopeOut.model_validate(result)


@router.put("/list-columns/{scope}", dependencies=[Depends(_lock_scope)], response_model=schemas.ListScopeOut)
def save_column_config(
    scope: str,
    payload: schemas.ListColumnSave,
    db: Session = Depends(get_db),
    _user: CurrentUser = manage_list_columns,
) -> schemas.ListScopeOut:
    """整表保存某列表的列显示与顺序；所有列均可隐藏与调序，越界或未知列返回 422。"""
    result = configs.save_config(
        db,
        scope,
        [item.model_dump() for item in payload.items],
        actor=_user.username,
    )
    return schemas.ListScopeOut.model_validate(result)


@router.delete("/list-columns/{scope}", dependencies=[Depends(_lock_scope)], response_model=schemas.ListScopeOut)
def reset_column_config(
    scope: str,
    db: Session = Depends(get_db),
    _user: CurrentUser = manage_list_columns,
) -> schemas.ListScopeOut:
    """恢复默认：清空该列表的显示配置，回到注册表顺序与全列可见（自定义列定义保留）。"""
    result = configs.reset_config(db, scope, actor=_user.username)
    return schemas.ListScopeOut.model_validate(result)
