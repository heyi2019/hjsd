"""氪金联盟共用一个登录，微博按 ERP 账号管理 Playwright 会话，只在内部脚本页开放数据绑定。"""
from __future__ import annotations

import asyncio
import re
from fnmatch import fnmatchcase
from os import getenv
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit


_ROOT = Path(__file__).resolve().parents[4]
_MODULES = _ROOT / "desktop/workbench/weibo_publisher"
_PROFILES = Path(getenv("WEIBO_PROFILE_DIR", _ROOT / "runtime/weibo-publisher"))
_ORIGIN = "https://workbench.invalid/"
_sessions = {}
MERCHANT = "merchant"
_MERCHANT_HOSTS = {"kejinlianmeng.com", "yxjyzh.com"}
_WEIBO_HOSTS = {"weibo.com", "www.weibo.com", "passport.weibo.com"}


def session_key(uid, action, payload):
    if action == "syncPrice":
        return MERCHANT
    if action == "collect" and not payload.get("existing"):
        return MERCHANT
    return uid


def scoped_key(key, team_id):
    # 已有宜游轩工作室保留原登录目录和进程锁。
    return key if team_id in (None, 1) else f"team-{team_id}-{key}"


def is_merchant(key):
    return key == MERCHANT or str(key).endswith("-merchant")


def profile_path(uid, is_admin, key):
    if str(key).startswith("team-") and all(part.isdecimal() or part == MERCHANT for part in key.split("-")[1:]):
        return _PROFILES / key
    if key == MERCHANT:
        return _PROFILES / "merchant"
    legacy = _PROFILES / "browser"
    return legacy if uid == 1 and is_admin and legacy.is_dir() else _PROFILES / f"browser-{uid}"



async def _module(route):
    name = urlsplit(route.request.url).path[1:]
    if not name:
        await route.fulfill(content_type="text/html", body="<!DOCTYPE html><meta charset=utf-8>")
    elif (name in {"chrome/collectionFilters.js", "chrome/gameScreen.js"} or
          (Path(name).name == name and name.endswith((".js", ".mjs")) and (_MODULES / name).is_file())):
        await route.fulfill(path=_MODULES / name, content_type="text/javascript")
    else:
        await route.abort()


async def _open_warehouse(page):
    """官网默认落在公告页，采集只进入王者荣耀号库，不操作交易按钮。"""
    path = "/account/recycle_warehouse/index/kr"
    warehouse = page.locator(f'iframe[src*="{path}"]:visible')
    if not await warehouse.count():
        links = [page.locator("a:visible").filter(has_text=re.compile(r"^\s*" + label + r"\s*$"))
                 for label in ("氪金联盟", "商户间交易", "号库提号")]
        if not await links[2].count():
            if not await links[1].count():
                await links[0].click(timeout=3500)
            await links[1].click(timeout=3500)
        await links[2].click(timeout=3500)
    await warehouse.wait_for(timeout=5000)
    frame = await (await warehouse.element_handle()).content_frame()
    if not frame:
        raise ValueError("氪金联盟号库尚未加载")
    await frame.wait_for_url("https://kejinlianmeng.com" + path + "*", timeout=5000)
    if frame.url.split("?")[0] != "https://kejinlianmeng.com" + path:
        raise ValueError("氪金联盟号库地址不匹配")
    if frame.url != "https://kejinlianmeng.com" + path + "?game_id=1":
        await frame.get_by_role("link", name="王者荣耀", exact=True).click(timeout=3500)
        await frame.wait_for_url("https://kejinlianmeng.com" + path + "?game_id=1", timeout=5000)


class BrowserSession:
    def __init__(self, context, key):
        self.hosts = _MERCHANT_HOSTS if is_merchant(key) else _WEIBO_HOSTS
        self.login = None
        self.context = context
        self.pages = {}
        self.sequence = 0
        self.panel = None
        self.callbacks = {}

    def register(self, page):
        self.sequence += 1
        key = self.sequence
        self.pages[key] = page
        page.on("close", lambda: self.pages.pop(key, None))
        return key

    async def tabs(self, method, args):
        if method == "tabs.query":
            urls = args.get("info", {}).get("url", "*")
            patterns = urls if isinstance(urls, list) else [urls]
            return [{"id": key, "url": page.url, "status": "complete"}
                    for key, page in self.pages.items()
                    if any(fnmatchcase(page.url, pattern) for pattern in patterns)]
        if method == "tabs.create":
            page = await self.context.new_page()
            key = self.register(page)
            props = args
        else:
            key = args.get("id", args.get("tabId"))
            page = self.pages.get(key)
            if page is None:
                raise ValueError("目标标签页不存在")
            props = args.get("props", {})
        if method == "tabs.remove":
            return await page.close()
        if method == "scripting.executeScript":
            if urlsplit(page.url).hostname not in self.hosts:
                raise ValueError("平台页面已跳转，请重新登录")
            frames = page.frames
            documents = args.get("documentIds")
            ids = range(len(frames)) if documents or args.get("allFrames") else args.get("frameIds") or [0]
            replies = []
            for index in ids:
                frame = frames[index]
                if urlsplit(frame.url).hostname != urlsplit(page.url).hostname:
                    continue
                # 翻页会在同一 frame 内替换文档，只在采集时选定的文档上操作。
                reply = await frame.evaluate(
                    """async ([ids, args]) => {
                        const documentId = document.__erpDocumentId ??= crypto.randomUUID();
                        if (ids && !ids.includes(documentId)) return null;
                        return {documentId, result: await (""" + args["fnSource"] + """)(...args)};
                    }""", [documents, args.get("args", [])])
                if reply:
                    replies.append({**reply, "frameId": index})
            return replies
        if method not in ("tabs.create", "tabs.get", "tabs.update"):
            raise ValueError("不支持的浏览器操作")
        url = props.get("url")
        if url and url != "about:blank":
            target = urlsplit(url)
            if (target.scheme != "https" or target.hostname not in self.hosts
                    or target.username or target.password or target.port not in (None, 443)):
                raise ValueError("链接不属于当前登录平台")
            await page.goto(url, wait_until="domcontentloaded")
            if url == "https://kejinlianmeng.com/panel" and page.url.rstrip("/") == url:
                await _open_warehouse(page)
        return {"id": key, "url": page.url, "status": "complete"}

    def binding(self, name):
        async def invoke(value):
            return await asyncio.to_thread(self.callbacks[name], value)
        return invoke

    async def run(self, command, state, save, stock, progress):
        # 会话串行执行。只复用该账号的脚本环境，每次操作重新装载版本和回调。
        if self.panel is None or self.panel.is_closed():
            panel = await self.context.new_page()
            await panel.route(_ORIGIN + "**", _module)
            await panel.goto(_ORIGIN)
            await panel.add_script_tag(path=_MODULES / "host-shim.js")
            await panel.expose_function("__tabs", self.tabs)
            for name in ("__save", "__stock", "__progress"):
                await panel.expose_function(name, self.binding(name))
            self.panel = panel
        self.callbacks = {"__save": save, "__stock": stock, "__progress": progress}
        try:
            return await self.panel.evaluate("async data => (await import('./browserSession.js')).run(data)",
                                             {"command": command, "state": state})
        finally:
            self.callbacks.clear()


def current_session(key):
    return _sessions[key][1] if key in _sessions else None


async def session_for(uid, is_admin, key):
    if key not in _sessions:
        profile = profile_path(uid, is_admin, key)
        from playwright.async_api import async_playwright
        driver = await async_playwright().start()
        try:
            context = await driver.chromium.launch_persistent_context(profile, channel="chromium", headless=True,
                                                                      accept_downloads=False)
        except BaseException:
            await driver.stop()
            raise
        session = BrowserSession(context, key)
        _sessions[key] = (driver, session)
    return _sessions[key][1]


async def run(user, **kwargs):
    from playwright.async_api import Error
    command = kwargs["command"]
    key = scoped_key(session_key(user.id, command["action"], command["payload"]), getattr(user, "active_team_id", None))
    session = await session_for(user.id, user.is_admin, key)
    try:
        if session.login:
            if not session.login.page.is_closed() and monotonic() < session.login.until:
                return {"ok": False, "error": "请先完成或关闭当前官网登录窗口。"}
            await close(key)
            session = await session_for(user.id, user.is_admin, key)
        return await session.run(**kwargs)
    except Error:
        await close(key)
        raise


def active(uid):
    return uid in _sessions


async def close(uid):
    pair = _sessions.pop(uid, None)
    if pair:
        driver, session = pair
        try:
            await session.context.close()
        finally:
            await driver.stop()
