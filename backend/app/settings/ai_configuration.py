"""DeepSeek 接口配置：加密保存，响应和审计均不包含密钥。"""
import base64
import hashlib
import json
import socket
from typing import Annotated
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Validation
from app.core.security import CurrentUser, PERM_OPTION_SET_MANAGE
from app.core.settings import get_settings
from app.domain.options import OptionSet
from app.settings.ai_model_selection import CODE, DEFAULT_MODEL, update_deepseek_references
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit

router = APIRouter(tags=["AI configuration"])
access = require_permissions(PERM_OPTION_SET_MANAGE)


class ConfigurationIn(BaseModel):
    api_key: SecretStr | None = None
    model: str = Field(default=DEFAULT_MODEL, min_length=1, max_length=100, pattern=r"^[a-zA-Z0-9._-]+$")


def cipher() -> Fernet:
    secret = get_settings().jwt_secret_key.encode()
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(b"erp:ai-configuration:" + secret).digest()))


def output(row: OptionSet | None) -> dict:
    return {"provider": "deepseek", "model": row.label if row else DEFAULT_MODEL, "has_api_key": bool(row and row.description)}


@router.get("/ai-configuration")
def get_configuration(db: Annotated[Session, Depends(get_db)], user: CurrentUser = access) -> dict:
    return output(db.scalar(select(OptionSet).where(OptionSet.code == CODE)))


@router.put("/ai-configuration")
def save_configuration(payload: ConfigurationIn, db: Annotated[Session, Depends(get_db)], user: CurrentUser = access) -> dict:
    api_key = payload.api_key.get_secret_value() if payload.api_key is not None else None
    if api_key is not None and (not api_key or len(api_key) > 512 or any(char.isspace() for char in api_key)):
        raise Validation("API Key 格式无效")
    db.execute(select(func.pg_advisory_xact_lock(15004061)))
    update_deepseek_references(db, payload.model, user.username)
    db.execute(insert(OptionSet).values(code=CODE, label=payload.model, group="SYSTEM", editable=False, options=[], created_by=user.username, updated_by=user.username).on_conflict_do_nothing(index_elements=["code"]))
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE).with_for_update().execution_options(populate_existing=True))
    if api_key is None and not row.description:
        raise Validation("请先填写 DeepSeek API Key")
    before = output(row)
    row.label = payload.model
    if api_key is not None:
        row.description = cipher().encrypt(api_key.encode()).decode()
    row.updated_by = user.username
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_configuration", entity_id=CODE, actor=user.username, before=before, after=output(row))
    db.flush()
    return output(row)


@router.post("/ai-configuration/test")
def test_connection(db: Annotated[Session, Depends(get_db)], user: CurrentUser = access) -> dict:
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    if row is None or not row.description:
        raise Validation("请先保存 DeepSeek API Key")
    try:
        api_key = cipher().decrypt(row.description.encode()).decode()
    except (InvalidToken, UnicodeError, ValueError):
        raise Validation("已保存的密钥无法读取，请重新配置 API Key") from None
    body = json.dumps({"model": row.label, "messages": [{"role": "user", "content": "Hi"}], "max_tokens": 1, "stream": False}).encode()
    request = Request("https://api.deepseek.com/chat/completions", data=body,
                      headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}, method="POST")
    try:
        with urlopen(request, timeout=15) as response:
            payload = json.loads(response.read(65536))
            if not isinstance(payload, dict) or not payload.get("choices"):
                raise Validation("DeepSeek 返回的数据异常，请稍后重试")
    except HTTPError as error:
        if error.code in (401, 403):
            raise Validation("DeepSeek 验证失败，请检查 API Key 密钥和权限") from None
        if error.code == 402:
            raise Validation("DeepSeek 账户余额不足，请充值后重试") from None
        if error.code == 429:
            raise Validation("DeepSeek 请求过于频繁，请稍后重试") from None
        raise Validation(f"DeepSeek 请求失败（HTTP {error.code}），请检查模型配置或稍后重试") from None
    except (URLError, TimeoutError, socket.timeout, OSError):
        raise Validation("无法连接 DeepSeek，请检查服务器网络后重试") from None
    except (ValueError, UnicodeError):
        raise Validation("DeepSeek 返回的数据异常，请稍后重试") from None
    return {"message": "连接成功"}
