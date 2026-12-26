"""资金账户（资金池）主数据端点（BAS-02/03，从原 router.py 逐字拆出）。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import (
    CurrentUser, PERM_INVENTORY_CANCEL, PERM_INVENTORY_READ, PERM_ORDER_CANCEL, PERM_ORDER_EVENT_POST, PERM_ORDER_READ,
)
from app.core.actor import actor_name as _actor
from app.settings.field_definitions import schemas
from app.settings.field_definitions.pools import (
    create_pool as foundation_create_pool,
    delete_pool as foundation_delete_pool,
    list_pools as foundation_list_pools,
    reorder_pools as foundation_reorder_pools,
    set_pool_status as foundation_set_pool_status,
    update_pool as foundation_update_pool,
)
from app.settings.auth.session import require_permissions
from ._router_shared import manage_pools

# 各独立页签只取已授权账户的选项，余额与总览另行鉴权。
_POOL_READ_PERMISSIONS = (
    "pool.manage", "finance.read", "finance.overview.read", "finance.center",
    "studio.invest", "studio.withdraw", "studio.read", "reconciliation.read", "payroll.pay", "inventory.sale",
)
read_access = require_permissions(*_POOL_READ_PERMISSIONS, PERM_INVENTORY_CANCEL, PERM_ORDER_CANCEL, PERM_ORDER_EVENT_POST, require_all=False)

router = APIRouter(tags=["BAS-02/03 业务与资金主数据"])

# --------------------------------------------------------------------- 资金账户
@router.get("/pools", response_model=list[schemas.PoolOut])
def list_pools(
    include_disabled: bool = Query(default=True),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_access,
) -> list[schemas.PoolOut]:
    # 单独授权的退款和收支岗只取可选账户，不开放停用账户、备注、余额及管理权限。
    options_only = not _user.has_any(_POOL_READ_PERMISSIONS)
    if options_only:
        inventory = _user.has(PERM_INVENTORY_CANCEL) and _user.has_any((PERM_INVENTORY_READ, PERM_ORDER_READ))
        orders = _user.has(PERM_ORDER_READ) and (_user.has(PERM_ORDER_CANCEL) or not include_disabled)
        if not _user.has(PERM_ORDER_EVENT_POST) or not (inventory or orders):
            raise PermissionDenied("当前角色无权查看业务账户")
    pools = foundation_list_pools(db, include_disabled=include_disabled and not options_only, user=_user)
    options = [schemas.PoolOut.model_validate(pool) for pool in pools]
    if options_only:
        for option in options:
            option.note = None
    return options


@router.put("/pools/order", response_model=list[schemas.PoolOut])
def reorder_pools(
    payload: schemas.PoolOrderUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_pools,
) -> list[schemas.PoolOut]:
    pools = foundation_reorder_pools(db, payload.ids, payload.expected_ids, actor=_actor(user))
    return [schemas.PoolOut.model_validate(pool) for pool in pools]


@router.post("/pools", response_model=schemas.PoolOut, status_code=201)
def create_pool(
    payload: schemas.PoolCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_pools,
) -> schemas.PoolOut:
    pool = foundation_create_pool(
        db,
        name=payload.name,
        actor=_actor(user),
        is_default=payload.is_default,
        note=payload.note,
    )
    return schemas.PoolOut.model_validate(pool)


@router.patch("/pools/{pool_id}", response_model=schemas.PoolOut)
def update_pool(
    pool_id: int,
    payload: schemas.PoolUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_pools,
) -> schemas.PoolOut:
    changes = payload.model_dump(exclude_unset=True)
    pool = foundation_update_pool(db, pool_id, actor=_actor(user), **changes)
    return schemas.PoolOut.model_validate(pool)


@router.patch("/pools/{pool_id}/status", response_model=schemas.PoolOut)
def set_pool_status(
    pool_id: int,
    payload: schemas.PoolStatusUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_pools,
) -> schemas.PoolOut:
    pool = foundation_set_pool_status(db, pool_id, payload.status.value, actor=_actor(user))
    return schemas.PoolOut.model_validate(pool)


@router.delete("/pools/{pool_id}", status_code=204)
def delete_pool(
    pool_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_pools,
) -> Response:
    """V17：有流水的池会被 Service 拦下来，此处不提供绕过开关。"""
    foundation_delete_pool(db, pool_id, actor=_actor(user))
    return Response(status_code=204)
