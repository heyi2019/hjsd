"""OpenAI 出口选择、管理员逐台授权和微信助手心跳。"""
from base64 import b64decode, b64encode
from hashlib import sha256
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import Field, SecretStr
from redis.exceptions import RedisError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.schemas import RequestModel
from app.core.security import CurrentUser, PERM_ARTWORK_CONFIGURE, PERM_OPTION_SET_MANAGE, PERM_WECHAT_READ
from app.domain.options import OptionSet
from app.settings.auth.session import require_permissions
import app.shared.ai.openai_channel as openai_channel
from app.shared.audit import record_audit
from app.shared.ai.openai_network import CODE, policy

router = APIRouter(prefix="/openai-network")
assistant_router = APIRouter(prefix="/wechat/openai-network")
DB = Annotated[Session, Depends(get_db)]
Manager = Annotated[CurrentUser, require_permissions(PERM_OPTION_SET_MANAGE, PERM_ARTWORK_CONFIGURE)]
Assistant = Annotated[CurrentUser, require_permissions(PERM_WECHAT_READ)]


class Change(RequestModel):
    revision: int
    mode: Literal["AUTO", "CLOUD", "DEVICE"]
    devices: list[str] = Field(max_length=12)


class Heartbeat(RequestModel):
    identity: SecretStr = Field(min_length=64, max_length=64)
    platform: Literal["macOS", "Windows"]
    ticket: str = Field(default="", pattern="^([0-9a-f]{48})?$")
    data: str = Field(default="", max_length=175000)
    failed: bool = False


def snapshot(state):
    try:
        live = openai_channel.online()
    except (OSError, RedisError):
        live = {}
    approved = state["devices"]
    return {"revision": state["revision"], "mode": state["mode"], "devices": [
        {"id": key, "name": label, "online": key in live, "approved": key in approved}
        for key, label in {**live, **approved}.items()
    ]}


@router.get("")
def read(db: DB, user: Manager) -> dict:
    return snapshot(policy(db)[1])


@router.put("")
def update(payload: Change, db: DB, user: Manager) -> dict:
    db.execute(select(func.pg_advisory_xact_lock(15004062)))
    row, old = policy(db)
    if old["revision"] != payload.revision:
        raise Conflict("网络设置已变化，请刷新设备")
    known = {item["id"]: item["name"] for item in snapshot(old)["devices"]}
    if not set(payload.devices).issubset(known):
        raise Validation("电脑已离线，请刷新设备后重试")
    new = {"revision": old["revision"] + 1, "mode": payload.mode,
           "devices": {key: known[key] for key in payload.devices}}
    if row is None:
        row = OptionSet(code=CODE, label="OpenAI 网络", group="SYSTEM", editable=False, created_by=user.username)
        db.add(row)
    row.options = [new]
    row.updated_by = user.username
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="openai_network", entity_id=CODE,
                 actor=user.username, before=old, after=new)
    return snapshot(new)


@assistant_router.post("/exchange")
def exchange(request: Request, payload: Heartbeat, db: DB, user: Assistant) -> dict:
    if not getattr(request.state, "wechat_collector", False):
        raise PermissionDenied("请使用微信助手登录")
    device = sha256(f"{user.id}:{payload.identity.get_secret_value()}".encode()).hexdigest()
    _, state = policy(db)
    approved = device in state["devices"] and state["mode"] != "CLOUD"
    try:
        data = b64decode(payload.data, validate=True)
    except ValueError as exc:
        raise Validation("连接数据无效") from exc
    if len(data) > openai_channel.BLOCK or (not payload.ticket and (data or payload.failed)):
        raise Validation("连接数据无效")
    label = f"{user.username} · {payload.platform} · {device[:8]}"
    ticket, outgoing = openai_channel.exchange(device, label, payload.ticket, data, payload.failed, approved)
    return {"device": device[:8], "ticket": ticket, "data": b64encode(outgoing).decode(), "approved": approved}
