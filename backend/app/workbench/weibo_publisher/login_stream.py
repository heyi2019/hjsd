"""同源登录窗口的实时交互。只连接已打开的氪金联盟窗口，不接受业务命令。"""
from __future__ import annotations

import asyncio
import json
from base64 import b64decode
from time import monotonic

from fastapi import Request, WebSocket, WebSocketDisconnect

from app.core.database import get_session_factory
from app.core.errors import AppError, PermissionDenied
from app.core.security import PERM_WEIBO_USE
from app.core.settings import get_settings
from app.settings.auth.session import get_current_user
from app.workbench.weibo_publisher import browser, commands, schemas


def _authorize(scope, token, dev_user):
    # 复用 ERP 的登出、改密、账户停用及权限校验。每次查询后立即释放数据库连接。
    request = Request({**scope, "type": "http", "method": "GET"})
    with get_session_factory()() as db:
        user = get_current_user(request, f"Bearer {token}" if token else None, dev_user, get_settings(), db)
        if not user.has(PERM_WEIBO_USE) or not user.has("weibo.settings"):
            raise PermissionDenied("缺少微博铺货权限")
        return db.get_bind(), user


async def _message(ws):
    raw = await ws.receive_text()
    if len(raw) > 8192:
        raise ValueError
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError
    return data


def _input(window, data):
    if len(data) != 1 or not data.keys() <= {"moves", "pointer", "key"} or None in data.values():
        raise ValueError
    return schemas.LoginViewRequest(platform="merchant", mode="check", window=window, **data)


async def _stream(ws, window, token, dev_user):
    check = schemas.LoginViewRequest(platform="merchant", mode="check", window=window)
    bind, user = await asyncio.to_thread(_authorize, ws.scope, token, dev_user)
    changed = asyncio.Event()
    active_until = 0.0
    outstanding = 0
    last_auth = monotonic()

    async def render(request):
        nonlocal last_auth
        if monotonic() - last_auth >= 1:
            _, current = await asyncio.to_thread(_authorize, ws.scope, token, dev_user)
            if current.id != user.id or current.active_team_id != user.active_team_id:
                raise ValueError
            last_auth = monotonic()
        return await commands.render_view(bind, browser.MERCHANT, user, request, streaming=True)

    async def read_inputs():
        nonlocal active_until, outstanding
        start, count = monotonic(), 0
        while True:
            data = await _message(ws)
            now = monotonic()
            if now - start >= 1:
                start, count = now, 0
            count += 1
            if count > 120:
                raise ValueError
            if data == {"ack": True} and outstanding:
                outstanding -= 1
                changed.set()
                continue
            result = await render(_input(window, data))
            if not result.get("accepted"):
                return result
            active_until = monotonic() + 1.2
            changed.set()

    async def frames():
        nonlocal outstanding
        last_image = None
        last_sent = monotonic()
        while True:
            changed.clear()
            if outstanding < 2:
                result = await render(check)
                if result.get("error") or result.get("loggedIn"):
                    return result
                image = result.get("image")
                if image and image != last_image:
                    outstanding += 1
                    await ws.send_bytes(b64decode(image.split(",", 1)[1], validate=True))
                    last_image, last_sent = image, monotonic()
                elif result.get("waiting") and last_image:
                    await ws.send_json({"waiting": True})
                    last_image = None
            if monotonic() - last_sent > 5:
                await ws.send_json({"alive": True})
                last_sent = monotonic()
            # 操作期间限制截图频率，空闲时仅检测官网状态。慢连接不累积旧帧。
            await asyncio.sleep(0.10)
            if monotonic() >= active_until or outstanding >= 2:
                try:
                    await asyncio.wait_for(changed.wait(), 0.85)
                except TimeoutError:
                    pass

    await ws.send_json({"ready": True})
    tasks = [asyncio.create_task(read_inputs()), asyncio.create_task(frames())]
    try:
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        outcome = next(iter(done)).result()
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    await ws.send_json(outcome)


async def login_stream(ws: WebSocket):
    origin, host = ws.headers.get("origin"), ws.headers.get("host")
    local = get_settings().is_development and origin in {"http://localhost:5188", "http://127.0.0.1:5188"}
    if not host or ws.scope["query_string"] or origin != ("http://" if local else "https://") + host:
        await ws.close(code=1008)
        return
    await ws.accept()
    try:
        async with asyncio.timeout(5):
            hello = await _message(ws)
        if set(hello) != {"window", "token", "devUser"}:
            raise ValueError
        token, dev = hello["token"], hello["devUser"]
        if not (isinstance(token, str) and token and dev is None) and not (
                local and token is None and isinstance(dev, str) and dev):
            raise ValueError
        async with asyncio.timeout(300):
            await _stream(ws, hello["window"], token, dev if local else None)
    except (ValueError, KeyError, AppError, TimeoutError):
        await ws.close(code=1008)
        return
    except (WebSocketDisconnect, OSError):
        return
    await ws.close()
