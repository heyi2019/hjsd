"""工作台微博商品共享接口。"""
from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_WEIBO_USE
from app.settings.auth.session import require_permissions
from app.workbench.weibo_publisher import schemas, service

router = APIRouter(prefix="/workbench/weibo/products", tags=["微博铺货助手"])
DB = Annotated[Session, Depends(get_db)]


@router.get("", response_model_exclude_none=True)
def list_products(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.ProductsOut:
    return service.list_products(db, user)


@router.post("/sync", response_model_exclude_none=True)
def sync_products(
    payload: schemas.SyncRequest, db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE),
) -> schemas.ProductsOut:
    return service.sync_products(db, user, payload)


@router.post("/{goods}/read", response_model_exclude_none=True)
def mark_read(
    goods: schemas.Goods, payload: schemas.ReadRequest, db: DB,
    user: CurrentUser = require_permissions(PERM_WEIBO_USE),
) -> schemas.ProductOut:
    return service.mark_read(db, user, goods, payload.alert_id)


@router.patch("/{goods}", response_model_exclude_none=True)
def edit_product(goods: schemas.Goods, payload: schemas.EditRequest, db: DB,
                 user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.ProductOut:
    return service.edit_product(db, user, goods, payload)


# 工作台状态后端化：整份快照一次拉取、一次提交，按账号隔离。
state_router = APIRouter(prefix="/workbench/weibo/state", tags=["微博铺货工作台状态"])


@state_router.get("", response_model_exclude_none=True)
def get_state(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.StateOut:
    return service.load_state(db, user)


@state_router.put("", response_model_exclude_none=True)
def put_state(payload: schemas.StateIn, db: DB,
              user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.StateOut:
    return service.save_state(db, user, payload)


# ── 本机执行器命令 ────────────────────────────────────────────────────────
command_router = APIRouter(prefix="/workbench/weibo/commands", tags=["微博铺货执行命令"])


@command_router.get("/worker", response_model_exclude_none=True)
def worker_state(user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> dict:
    from app.workbench.weibo_publisher.worker import worker_status
    return worker_status()


@command_router.post("/claim", response_model_exclude_none=True)
def claim(payload: schemas.CommandClaim, db: DB,
          user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.ClaimOut:
    command, lease = service.claim_command(db, user)
    return schemas.ClaimOut(command=schemas.CommandOut(**command) if command else None, lease=lease)


@command_router.get("", response_model_exclude_none=True)
def list_commands(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandsOut:
    return schemas.CommandsOut(items=[schemas.CommandOut(**row) for row in service.list_commands(db, user)])


@command_router.post("", response_model_exclude_none=True)
def create_command(payload: schemas.CommandRequest, db: DB,
                   user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandOut:
    return schemas.CommandOut(**service.create_command(db, user, payload.action, payload.payload))


@command_router.post("/{command_id}/progress", response_model_exclude_none=True)
def progress(command_id: int, payload: schemas.CommandProgress, db: DB,
             lease: str = Header(alias="X-Weibo-Lease"),
             user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandOut:
    return schemas.CommandOut(**service.report_progress(db, user, command_id, lease, payload.progress))


@command_router.post("/{command_id}/finish", response_model_exclude_none=True)
def finish(command_id: int, payload: schemas.CommandFinish, db: DB,
           lease: str = Header(alias="X-Weibo-Lease"),
           user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandOut:
    return schemas.CommandOut(**service.finish_command(db, user, command_id, lease, payload.result, payload.error))


@command_router.post("/{command_id}/cancel", response_model_exclude_none=True)
def cancel(command_id: int, db: DB,
           user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandOut:
    return schemas.CommandOut(**service.cancel_command(db, user, command_id))
