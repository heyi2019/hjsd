"""仅 OpenAI 业务请求可使用授权电脑。ERP 完成 TLS 握手后才提交一次请求。"""
import http.client
import ssl
import time
from urllib.error import HTTPError

from redis.exceptions import RedisError
from sqlalchemy import select

from app.core.database import get_session_factory
from app.domain.options import OptionSet
from app.shared.team_scope import bind_team, current_team
import app.shared.ai.openai_channel as openai_channel

CODE = "OPENAI_NETWORK"
HOST = "api.openai.com"
URLS = frozenset(f"https://{HOST}/v1/{path}" for path in ("chat/completions", "images/generations"))


class NetworkUnavailable(OSError):
    pass


def policy(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE, OptionSet.team_id == current_team(db)))
    return row, row.options[0] if row else {"mode": "AUTO", "devices": {}, "revision": 0}


def _connection(devices, timeout):
    deadline = time.monotonic() + min(timeout, 16)
    for device in devices:
        remaining = deadline - time.monotonic()
        if remaining < 1:
            break
        raw = None
        try:
            raw = openai_channel.connect(device)
            raw.settimeout(min(8, remaining))
            connection = http.client.HTTPSConnection(HOST, timeout=timeout)
            connection.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=HOST)
            connection.sock.settimeout(timeout)
            return connection
        except (OSError, RedisError):
            if raw is not None:
                raw.close()
    return None


def open_model(request, direct, *, timeout, team_id=None):
    if request.full_url not in URLS or request.get_method() != "POST":
        return direct(request, timeout=timeout)
    with get_session_factory()() as db:
        if team_id is not None:
            bind_team(db, team_id)
        _, state = policy(db)
    if state["mode"] == "CLOUD":
        return direct(request, timeout=timeout)
    connection = None
    if state["devices"]:
        try:
            available = openai_channel.online()
            connection = _connection([key for key in state["devices"] if key in available], timeout)
        except (OSError, RedisError):
            pass
    if not connection:
        if state["mode"] == "DEVICE":
            raise NetworkUnavailable("授权电脑离线、忙碌或无法连接 OpenAI，请检查助手和系统代理")
        return direct(request, timeout=timeout)
    # 不重放已经开始发送的请求，也不跟随重定向。只传模型所需的两个请求头。
    try:
        connection.request("POST", request.selector, body=request.data, headers={
            "Authorization": request.get_header("Authorization"),
            "Content-Type": request.get_header("Content-type", "application/json"),
            "Connection": "close",
        })
        response = connection.getresponse()
        # 保留响应的读取文件，即使服务端忽略 Connection: close 也能读完正文。
        if connection.sock is not None:
            connection.sock.close()
            connection.sock = None
        if not 200 <= response.status < 300:
            raise HTTPError(request.full_url, response.status, response.reason, response.headers, response)
        return response
    except http.client.HTTPException as exc:
        raise OSError("OpenAI 响应中断") from exc
    finally:
        if getattr(connection, "sock", None) is not None:
            connection.close()
