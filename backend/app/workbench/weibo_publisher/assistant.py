"""微博助手主动连接 ERP。各进程只转交当前账号的任务编号与一次性参数。"""
from __future__ import annotations

import asyncio
import fcntl
import json
import os
from contextlib import suppress
from uuid import uuid4

from fastapi import Request, WebSocket, WebSocketDisconnect

from app.core import database
from app.core.errors import AppError, Conflict, PermissionDenied
from app.core.security import PERM_WEIBO_USE
from app.core.settings import get_settings
from app.settings.auth.session import get_current_user
from app.workbench.weibo_publisher import sessions

OFFLINE = "微博助手未连接，请在电脑上启动微博助手并登录相同账号和工作室。"
MAX_BYTES = 128 * 1024 * 1024
_STATUS = "assistant-status"


def required():
    return not get_settings().is_development or os.getenv("WEIBO_ASSISTANT_ONLY") == "1"


def _path(user):
    return sessions._directory() / f"a-{user.active_team_id or 0}-{user.id}.sock"


async def connected(user) -> bool | None:
    """跨进程询问 ERP 持有的连接。探测超时和明确离线分开展示。"""
    if not required():
        return False
    try:
        async with asyncio.timeout(2):
            return await dispatch(user, _STATUS, {})
    except (FileNotFoundError, ConnectionRefusedError):
        return False
    except (OSError, ValueError):
        return None


async def dispatch(user, cid, data):
    # 同一容器中连接可属于另一 Uvicorn 进程。只发一次，失联不重投。
    reader, writer = await asyncio.open_unix_connection(str(_path(user)), limit=2 * 1024 * 1024)
    try:
        writer.write(json.dumps([cid, data]).encode() + b"\n")
        await writer.drain()
        async with asyncio.timeout(25 if cid is None else 3600):
            response = await reader.readline()
        if not response:
            raise ConnectionError
        return json.loads(response)
    finally:
        writer.close()


def _identity(ws):
    request = Request({**ws.scope, "type": "http", "method": "GET"})
    with database.get_session_factory()() as db:
        user = get_current_user(request, ws.headers.get("authorization"), None, get_settings(), db)
        if not user.has(PERM_WEIBO_USE):
            raise PermissionDenied("没有微博铺货权限")
        return db.get_bind(), user


class Channel:
    def __init__(self, ws, user):
        self.ws = ws
        self.user = user
        self.serial = asyncio.Lock()
        self.replies = asyncio.Queue(maxsize=1)
        self.ready = False
        self.closed = asyncio.Event()
        self.close_code = 1008
        self.clients = set()

    async def authorize(self, permission):
        bind, user = await asyncio.to_thread(_identity, self.ws)
        if (user.id != self.user.id or user.active_team_id != self.user.active_team_id
                or not user.has(permission)):
            raise PermissionDenied("账号、工作室或铺货权限已变更")
        return bind, user

    async def exchange(self, packet, permission, callbacks=None):
        # 仅在一次已授权任务中响应指定回调，助手不能自行选择用户、任务或工作室。
        key = uuid4().hex
        try:
            await self.ws.send_json({**packet, "id": key})
            while True:
                async with asyncio.timeout(600 if callbacks else 23):
                    message = await self.replies.get()
                if not message or message.get("id") != key:
                    raise ConnectionError
                _, self.user = await self.authorize(permission)
                method, value = message["method"], message["value"]
                if method == "done" and isinstance(value, dict):
                    return value
                if not callbacks or method not in callbacks:
                    raise ValueError
                result = await asyncio.to_thread(callbacks[method], value)
                await self.ws.send_json({"type": "ack", "id": key, "value": result})
        except Exception as exc:
            # 版本冲突只中断当前命令。允许助手重连，不能将冲突当成登录失效。
            if isinstance(exc, Conflict):
                self.close_code = 1011
            self.closed.set()
            raise

    async def accept(self, reader, writer, handle):
        task = asyncio.current_task()
        self.clients.add(task)
        try:
            async with asyncio.timeout(5):
                cid, data = json.loads(await reader.readline())
            if cid == _STATUS:
                # 不占用执行队列，也不向助手发起任何第三方登录或浏览器操作。
                writer.write(b"true\n" if self.ready and not self.closed.is_set() else b"false\n")
                await writer.drain()
                return
            async with self.serial:
                if self.closed.is_set() or reader.at_eof():
                    return
                bind, user = await self.authorize("weibo.settings" if cid is None else PERM_WEIBO_USE)
                result = await handle(self, bind, user, cid, data)
                writer.write(json.dumps(result).encode() + b"\n")
                await writer.drain()
        except (AppError, OSError, ValueError, TimeoutError):
            return
        finally:
            writer.close()
            self.clients.discard(task)

    async def read(self):
        # 分块接收含截图的状态，保留网关和 Uvicorn 的单帧大小限制。
        try:
            while True:
                data = bytearray()
                while chunk := await self.ws.receive_bytes():
                    if len(data) + len(chunk) > MAX_BYTES:
                        raise ValueError
                    data.extend(chunk)
                packet = json.loads(data)
                if not isinstance(packet, dict) or self.replies.full():
                    raise ValueError
                self.replies.put_nowait(packet)
        except (WebSocketDisconnect, OSError, ValueError, KeyError):
            pass
        finally:
            self.closed.set()

    async def serve(self, path, handle):
        path.unlink(missing_ok=True)
        server = await asyncio.start_unix_server(lambda r, w: self.accept(r, w, handle), str(path),
                                                 limit=1024 * 1024)
        reader = None
        try:
            await self.ws.accept()
            reader = asyncio.create_task(self.read())
            await self.ws.send_json({"ready": True, "user": self.user.id, "team": self.user.active_team_id})
            self.ready = True
            while not self.closed.is_set():
                try:
                    await asyncio.wait_for(self.closed.wait(), 30)
                except TimeoutError:
                    await self.authorize(PERM_WEIBO_USE)
        finally:
            # Python 3.13 等待所有已接入的连接退出。先唤醒执行中的任务，避免互等。
            server.close()
            path.unlink(missing_ok=True)
            self.closed.set()
            if not self.replies.full():
                self.replies.put_nowait(None)
            if reader:
                reader.cancel()
                await asyncio.gather(reader, return_exceptions=True)
            await asyncio.gather(*self.clients, return_exceptions=True)
            await server.wait_closed()


async def connect(ws: WebSocket, handle):
    # 原生助手使用 Authorization 头。拒绝网页、查询串、开发态别名及重复绑定。
    code = 1008
    try:
        if (not required() or "origin" in ws.headers or ws.scope["query_string"]
                or not ws.headers.get("authorization")):
            raise ValueError
        _, user = await asyncio.to_thread(_identity, ws)
        path = _path(user)
        with path.with_suffix(".lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            channel = Channel(ws, user)
            await channel.serve(path, handle)
            code = channel.close_code
    except (AppError, ValueError, OSError, WebSocketDisconnect):
        pass
    with suppress(RuntimeError, OSError):
        await ws.close(code=code)
