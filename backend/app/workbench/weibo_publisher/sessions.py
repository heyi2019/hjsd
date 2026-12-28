"""同一台主机的 ERP 进程复用账号标签。没有独立服务、TCP 端口或任务轮询。"""
from __future__ import annotations

import asyncio
import fcntl
import json
import os
from contextlib import suppress
from hashlib import sha256
from pathlib import Path

from app.workbench.weibo_publisher import browser

_owners = {}
_capacity = asyncio.Semaphore(1)  # 每个 ERP 进程最多同时操作一个浏览器


def _directory():
    # macOS Unix 地址长度有限。目录仅允许当前系统用户访问，不放进附件目录。
    key = sha256(os.fsencode(browser._PROFILES.resolve())).hexdigest()[:16]
    path = Path(f"/tmp/erp-weibo-{os.getuid()}-{key}")
    path.mkdir(mode=0o700, exist_ok=True)
    info = path.lstat()
    if path.is_symlink() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise PermissionError("铺货会话目录权限异常")
    return path


class _Owner:
    def __init__(self, uid, path, lock, handle):
        self.uid = uid
        self.path = path
        self.lock = lock
        self.handle = handle
        self.serial = asyncio.Lock()
        self.timer = None
        self.server = None
        self.pending = 0
        self.closing = False

    async def accept(self, reader, writer):
        try:
            async with asyncio.timeout(5):
                cid, private = json.loads(await reader.readline())
            result = await self.execute(cid, private)
            # 登录区域仅在内存中传给请求进程，不进入命令历史或文件。
            writer.write(json.dumps(result).encode() + b"\n" if cid is None else b"ok\n")
            await writer.drain()
        except (ValueError, ConnectionError, TimeoutError):
            pass
        finally:
            writer.close()

    async def execute(self, cid, private):
        if self.closing:
            raise ConnectionError("会话正在关闭")
        if self.timer:
            self.timer.cancel()
        self.pending += 1
        try:
            async with self.serial, _capacity:
                return await self.handle(cid, private)
        finally:
            self.pending -= 1
            if not self.pending and not self.closing:
                if browser.active(self.uid):
                    self.timer = asyncio.get_running_loop().call_later(
                        900, lambda: asyncio.create_task(self.close()))
                else:
                    await self.close()

    async def close(self, force=False):
        if self.closing or (self.pending and not force):
            return
        self.closing = True
        if self.timer:
            self.timer.cancel()
        if self.server:
            self.server.close()
        try:
            async with self.serial:
                await browser.close(self.uid)
        finally:
            self.path.unlink(missing_ok=True)
            self.lock.close()
            _owners.pop(self.uid, None)


async def route(uid, cid, private, handle):
    path = _directory() / f"{uid}.sock"
    # 锁随进程退出由系统释放。只有持锁进程可清理上次异常退出留下的地址。
    for _ in range(100):
        owner = _owners.get(uid)
        if owner and not owner.closing:
            return await owner.execute(cid, private)
        lock = path.with_suffix(".lock").open("a")
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            lock.close()
            try:
                reader, writer = await asyncio.open_unix_connection(str(path), limit=1024 * 1024)
            except (FileNotFoundError, ConnectionRefusedError):
                await asyncio.sleep(0.05)
                continue
            # 仅传任务编号与不落库字段，不传大图。写入后若失联，不重投发布。
            try:
                writer.write(json.dumps([cid, private]).encode() + b"\n")
                await writer.drain()
                reply = await reader.readline()
                if cid is None and reply:
                    return json.loads(reply)
                if reply != b"ok\n":
                    raise ConnectionError("账号会话已中断")
                return
            finally:
                writer.close()
        owner = _Owner(uid, path, lock, handle)
        try:
            path.unlink(missing_ok=True)
            owner.server = await asyncio.start_unix_server(owner.accept, str(path))
            _owners[uid] = owner
        except BaseException:
            lock.close()
            raise
        return await owner.execute(cid, private)
    raise TimeoutError("账号会话暂不可用")


async def shutdown():
    if not _owners:
        return
    from playwright.async_api import Error
    for owner in list(_owners.values()):
        with suppress(OSError, Error):
            await owner.close(force=True)
