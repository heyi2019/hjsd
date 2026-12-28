"""微博助手。仅主动连接固定 ERP 服务，不开放本机端口，不保存 ERP 密码。"""
from __future__ import annotations

import asyncio
import getpass
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidHandshake

from app.workbench.weibo_publisher import browser, login_view
import local_inventory

HOST = "jr1y.work"
ENDPOINT = f"wss://{HOST}/api/workbench/weibo/commands/assistant"
MAX_BYTES = 128 * 1024 * 1024


class DirectConnection(connect):
    def process_redirect(self, exc):
        # 连接包含 Bearer 头，不允许重定向到其他地址。
        return exc


def login():
    username = input("ERP 账号：").strip()
    password = getpass.getpass("ERP 密码（不回显）：")
    conn = http.client.HTTPSConnection(HOST, timeout=15)
    try:
        conn.request("POST", "/api/auth/login", json.dumps({"username": username, "password": password}),
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise SystemExit("登录失败，请核对账号或稍后再试。")
        data = json.load(response)
    finally:
        conn.close()
    account = data["user"]
    choices = {str(t["id"]): t["name"] for t in account["team_choices"]}
    if not choices or account["must_change_password"]:
        raise SystemExit("请先在 ERP 完成改密并确认所属工作室。")
    if len(choices) > 1:
        for team, name in choices.items():
            print(team, name)
        team = input("选择工作室编号：").strip()
        if team not in choices:
            raise SystemExit("工作室编号无效。")
    else:
        team = next(iter(choices))
    print("当前工作室", choices[team])
    return {"Authorization": "Bearer " + data["access_token"], "X-Team-Id": team}, account["id"]


async def process(ws, identity, packet):
    uid, team = identity["user"], identity["team"]
    key = packet["id"]
    loop = asyncio.get_running_loop()
    lock = asyncio.Lock()

    async def send(method, value):
        async with lock:
            raw = json.dumps({"id": key, "method": method, "value": value},
                             ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
            if len(raw) > MAX_BYTES:
                raise ValueError("工作台资料过大")
            for start in range(0, len(raw), 1024 * 1024):
                await ws.send(raw[start:start + 1024 * 1024])
            await ws.send(b"")
            if method != "done":
                ack = json.loads(await ws.recv())
                if ack.get("type") != "ack" or ack.get("id") != key:
                    raise ConnectionError
                return ack["value"]

    def callback(method):
        # Playwright 的存储回调运行在线程池。等 ERP 确认落库后才允许继续操作。
        def call(value):
            if method == "save" and packet["command"]["action"] == "enqueue":
                value["settings"]["topics"] = packet["state"]["settings"]["topics"]
            result = asyncio.run_coroutine_threadsafe(send(method, value), loop).result(timeout=90)
            if method == "save" and packet["command"]["action"] in {"collect", "syncPrice", "enqueue"}:
                local_inventory.remember(browser._PROFILES, identity, value)
            return result
        return call

    if packet["type"] == "login":
        platform = browser.MERCHANT if packet["platform"] == "merchant" else uid
        fields = {k: packet[k] for k in ("mode", "window", "digit", "pointer", "moves", "streaming")}
        try:
            result = await login_view.render(browser.scoped_key(platform, team), uid, False, **fields)
        except login_view.Error:
            result = {"error": "微博助手无法打开官网，请检查本机网络。"}
    elif packet["type"] == "command":
        command = packet["command"]
        if command["action"] == "syncInventory":
            inventory = await asyncio.to_thread(local_inventory.read, browser._PROFILES, identity)
            await send("done", {"ok": True, "inventory": inventory})
            return
        user = SimpleNamespace(id=uid, active_team_id=team, is_admin=False)
        print(f"正在执行任务 #{command['id']}  {command['action']}", flush=True)
        try:
            result = await browser.run(user, command=command, state=packet["state"],
                                       save=callback("save"), stock=callback("stock"), progress=callback("progress"))
        except (login_view.Error, ValueError, OSError):
            result = {"ok": False, "error": "本机浏览器中断，请先核对第三方平台的实际结果。"}
    else:
        raise ValueError
    await send("done", result)


async def run(headers, uid):
    team = int(headers["X-Team-Id"])
    browser._PROFILES = Path.home() / "Library/Application Support/宜游轩/微博助手" / str(team) / str(uid)
    browser._PROFILES.mkdir(mode=0o700, parents=True, exist_ok=True)
    while True:
        try:
            async with DirectConnection(ENDPOINT, additional_headers=headers, proxy=None,
                                        max_size=MAX_BYTES, close_timeout=3) as ws:
                identity = json.loads(await asyncio.wait_for(ws.recv(), 10))
                if not identity.get("ready") or identity["user"] != uid or identity["team"] != team:
                    raise SystemExit("ERP 登录身份与所选工作室不一致。")
                print("微博助手已连接。请回到 ERP 操作，定时采集期间请保持电脑唤醒和此窗口打开。", flush=True)
                while True:
                    packet = json.loads(await ws.recv())
                    job = asyncio.create_task(process(ws, identity, packet))
                    closed = asyncio.create_task(ws.wait_closed())
                    try:
                        await asyncio.wait([job, closed], return_when=asyncio.FIRST_COMPLETED)
                        if not job.done():
                            raise ConnectionError
                        await job
                    finally:
                        for task in (job, closed):
                            task.cancel()
                        await asyncio.gather(job, closed, return_exceptions=True)
        except InvalidHandshake:
            raise SystemExit("连接被拒绝，请核对版本、登录有效期、权限和重复启动。") from None
        except ConnectionClosed as exc:
            if exc.rcvd and exc.rcvd.code == 1008:
                raise SystemExit("ERP 会话已结束，请重新登录并核对未完成任务。") from None
        except (OSError, TimeoutError):
            pass
        finally:
            for platform in (uid, browser.MERCHANT):
                await browser.close(browser.scoped_key(platform, team))
        print("连接中断，5 秒后重连。已开始的任务不会重发，请在 ERP 核对结果。", flush=True)
        await asyncio.sleep(5)


async def check():
    # 只打开内部脚本页，禁止自检登录 ERP 或访问第三方平台。
    with tempfile.TemporaryDirectory() as folder:
        browser._PROFILES = Path(folder)
        try:
            result = await browser.run(SimpleNamespace(id=1, active_team_id=1, is_admin=False),
                                       command={"id": 0, "action": "generateCopy",
                                                "payload": {"code": "YYW001", "price": "100", "facts": "测试"}},
                                       state={}, save=None, stock=None, progress=None)
            if not result.get("ok") or not result["result"].get("copy"):
                raise SystemExit("离线自检失败")
        finally:
            await browser.close(1)
    print("微博助手离线自检通过")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        if sys.argv[1:] == ["--check"]:
            asyncio.run(check())
        elif len(sys.argv) == 1:
            asyncio.run(run(*login()))
        else:
            raise SystemExit("仅支持 --check 离线自检")
    except KeyboardInterrupt:
        print("微博助手已关闭。")
    except (OSError, ValueError, KeyError, http.client.HTTPException, login_view.Error):
        raise SystemExit("微博助手启动失败，请检查网络、版本和浏览器安装。") from None
