"""工作台微博商品共享接口。"""
from __future__ import annotations

import subprocess
import sys
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response, WebSocket
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied, Validation
from app.core.settings import get_settings
from app.core.security import CurrentUser, PERM_WEIBO_USE
from app.settings.auth.session import require_permissions
from app.workbench.weibo_publisher import assistant, commands, login_stream, reviews, schedule, schemas, service

router = APIRouter(prefix="/workbench/weibo/products", tags=["微博铺货"])
DB = Annotated[Session, Depends(get_db)]


@router.get("", response_model_exclude_none=True)
def list_products(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.ProductsOut:
    return service.list_products(db, user)


@router.post("/sync", response_model_exclude_none=True)
def sync_products(
    payload: schemas.SyncRequest, db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.collect"),
) -> schemas.ProductsOut:
    if any(item.product is not None for item in payload.items) and not user.has("weibo.edit"):
        raise PermissionDenied("同步商品编辑资料需要商品编辑权限")
    return service.sync_products(db, user, payload)


@router.post("/{goods}/read", response_model_exclude_none=True)
def mark_read(
    goods: schemas.Goods, payload: schemas.ReadRequest, db: DB,
    user: CurrentUser = require_permissions(PERM_WEIBO_USE),
) -> schemas.ProductOut:
    return service.mark_read(db, user, goods, payload.alert_id)


@router.patch("/{goods}", response_model_exclude_none=True)
def edit_product(goods: schemas.Goods, payload: schemas.EditRequest, db: DB,
                 user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.edit")) -> schemas.ProductOut:
    return service.edit_product(db, user, goods, payload)


# 工作台状态后端化：整份快照一次拉取、一次提交，按账号隔离。
state_router = APIRouter(prefix="/workbench/weibo/state", tags=["微博铺货工作台状态"])


@state_router.get("", response_model_exclude_none=True)
def get_state(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.StateOut:
    return service.load_state(db, user)


@state_router.get("/summary", response_model_exclude_none=True)
def get_summary(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.StateOut:
    return service.load_state(db, user, summary=True)


@state_router.post("/assets")
def get_assets(payload: schemas.AssetRequest, db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> list[dict]:
    return service.load_assets(db, user, payload)


@state_router.put("/settings")
def put_settings(payload: schemas.SettingsUpdate, db: DB, tasks: BackgroundTasks,
                 user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.settings")) -> dict:
    revision, changed = service.save_settings(db, user, payload)
    if changed:
        tasks.add_task(schedule.update, user.id, payload.settings.collection_plan, user.active_team_id)
    db.commit()
    return {"revision": revision}


@state_router.get("/reviews")
def load_reviews(db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> dict:
    return reviews.load(db, user)


@state_router.put("/reviews")
def save_reviews(payload: schemas.ReviewBatch, db: DB, user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.edit")) -> dict:
    return reviews.save(db, user, payload)


@state_router.put("", response_model_exclude_none=True)
def put_state(payload: schemas.StateIn, db: DB, tasks: BackgroundTasks,
              user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.StateOut:
    current = schemas.StateIn.model_validate(service.load_state(db, user).model_dump())
    sections = {"jobs": "publish", "archives": "publish", "assets": "edit", "captures": "collect", "settings": "settings"}
    if not any(user.has("weibo." + action) for action in sections.values()):
        raise PermissionDenied("当前角色仅可查看铺货数据")
    for field, action in sections.items():
        if getattr(payload, field) != getattr(current, field) and not user.has("weibo." + action):
            raise PermissionDenied("无权修改该部分铺货数据")
    saved = service.save_state(db, user, payload)
    if payload.settings.collection_plan != current.settings.collection_plan:
        tasks.add_task(schedule.update, user.id, payload.settings.collection_plan, user.active_team_id)
    db.commit()
    return saved


# ── ERP 铺货任务 ────────────────────────────────────────────────────────
command_router = APIRouter(prefix="/workbench/weibo/commands", tags=["微博铺货执行命令"])
command_router.add_api_websocket_route("/login-stream", login_stream.login_stream)


@command_router.websocket("/assistant")
async def connect_assistant(ws: WebSocket):
    await assistant.connect(ws, commands.handle_assistant)


@command_router.get("/assistant-status")
async def assistant_status(response: Response, user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    return {"connected": await assistant.connected(user)}


@command_router.get("", response_model_exclude_none=True)
def list_commands(db: DB, command_id: int | None = None, summary: bool = False,
                  user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandsOut:
    return commands.history(db, user, command_id, summary)


@command_router.post("/open-website")
def open_website(payload: schemas.WebsiteRequest, request: Request,
                 user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.settings")) -> dict:
    # 只允许本机开发页交给系统 Chrome 打开固定官网，不传入配置目录或远程调试参数。
    if (not get_settings().is_development or sys.platform != "darwin" or not request.client
            or request.client.host not in {"127.0.0.1", "::1"}
            or request.headers.get("origin") not in {"http://127.0.0.1:5188", "http://localhost:5188"}
            or "forwarded" in request.headers or "x-forwarded-for" in request.headers):
        raise PermissionDenied("仅本机开发页可打开本机 Chrome")
    url = "https://kejinlianmeng.com/panel" if payload.platform == "merchant" else "https://weibo.com/"
    try:
        subprocess.run(["/usr/bin/open", "-b", "com.google.Chrome", url], check=True, timeout=5,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError) as exc:
        raise Validation("未能打开 Google Chrome，请检查浏览器是否已安装。") from exc
    return {"opened": True}


@command_router.post("/login-view")
async def login_view(payload: schemas.LoginViewRequest, db: DB, response: Response,
                     user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.settings")) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    return await commands.view(db, user, payload)


@command_router.post("", response_model_exclude_none=True)
def create_command(payload: schemas.CommandRequest, db: DB, tasks: BackgroundTasks,
                   user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandOut:
    return commands.submit(db, user, payload.action, payload.payload, tasks)


@command_router.post("/{command_id}/cancel", response_model_exclude_none=True)
def cancel(command_id: int, db: DB,
           user: CurrentUser = require_permissions(PERM_WEIBO_USE)) -> schemas.CommandOut:
    return commands.cancel(db, user, command_id)


@state_router.post("/chrome-page")
def chrome_page(payload: schemas.ChromePage, db: DB,
                user: CurrentUser = require_permissions(PERM_WEIBO_USE, "weibo.collect")) -> dict[str, int | str]:
    return service.import_chrome_page(db, user, payload)
