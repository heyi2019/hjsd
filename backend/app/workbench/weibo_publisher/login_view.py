"""云端只展示本人持有的官方登录标签。"""
from __future__ import annotations

import asyncio
from base64 import b64encode
from dataclasses import dataclass
from time import monotonic
from urllib.parse import urlsplit

from playwright.async_api import Error, Page

from app.workbench.weibo_publisher import browser, merchant_verification

_MERCHANT_PANEL = 'iframe.admin-iframe, a:has-text("号库提号")'
_PANEL = "https://kejinlianmeng.com/panel"
_PASSPORT = "https://passport.weibo.com/sso/signin"
_AVATAR = 'a[href*="/u/"][class*="avatar"], [class*="Nav_main"] a[href*="/u/"]'
_EXPIRED = {"error": "登录窗口已关闭或超时，请重新打开。"}
_BUSY = {"error": "已有登录窗口正在使用，请先在原窗口完成验证或关闭后重试。"}


@dataclass
class Login:
    uid: int
    window: str
    page: Page
    until: float
    dragging: bool = False


def _location(page):
    url = urlsplit(page.url)
    return (url.netloc, url.path.rstrip("/")) if url.scheme == "https" else ("", "")


async def _authenticated(page, merchant):
    host, path = _location(page)
    if merchant:
        return (host == "kejinlianmeng.com" and path == "/panel"
                and not await page.locator(".Login__protocol").count()
                and await page.locator(_MERCHANT_PANEL).count() > 0)
    return (host in {"weibo.com", "www.weibo.com"} and not path.startswith("/newlogin")
            and await page.locator(_AVATAR).first.is_visible())


async def _finish(session):
    login, session.login = session.login, None
    if login and not login.page.is_closed():
        await login.page.close()


async def _frame(login, merchant, *, streaming=False):
    page = login.page
    expected = ("kejinlianmeng.com", "/u/login") if merchant else ("passport.weibo.com", "/sso/signin")
    if _location(page) != expected:
        return {"waiting": True}
    if not merchant:
        # 微博仅提供官方扫码区，账号密码登录不可通过 ERP 操作。
        qr = page.locator('img[src*="qr.weibo.cn"],img[src*="qrcode"]').first
        if not await qr.is_visible():
            return {"waiting": True}
    data = await page.screenshot(type="jpeg", quality=58 if streaming else 82, timeout=3000, caret="initial",
                                 style="input { -webkit-text-security: disc !important; }")
    if _location(page) != expected:
        return {"waiting": True}
    if len(data) > 700000:
        return {"error": "官网页面过大，请关闭后重试。"}
    return {"image": "data:image/jpeg;base64," + b64encode(data).decode("ascii")}


async def _probe(session, merchant):
    """独立标签验证 ERP 会话，不回传页面、二维码和用户资料。"""
    page = await session.context.new_page()
    try:
        reply = await page.goto(_PANEL if merchant else "https://weibo.com/",
                                wait_until="domcontentloaded", timeout=12000)
        if reply and not reply.ok:
            return {"error": "官网暂时无法访问，请稍后再检查。"}
        if merchant and _location(page) == ("kejinlianmeng.com", "/panel"):
            try:
                await page.locator(_MERCHANT_PANEL).first.wait_for(state="attached", timeout=5000)
            except Error:
                if _location(page) == ("kejinlianmeng.com", "/panel"):
                    return {"error": "氪金联盟后台尚未加载，请稍后再检查。"}
        if not merchant:
            try:
                await page.locator(_AVATAR).first.wait_for(state="visible", timeout=5000)
            except Error:
                if not _location(page)[1].startswith("/newlogin") and _location(page)[0] != "passport.weibo.com":
                    return {"error": "微博暂未返回账号状态，请稍后再检查。"}
        return {"loggedIn": await _authenticated(page, merchant)}
    finally:
        await page.close()


async def render(key, uid, is_admin, mode, window, pointer=None, digit=None, moves=None, streaming=False):
    merchant = browser.is_merchant(key)
    session = browser.current_session(key)
    if mode == "status":
        if session and session.login:
            if session.login.until > monotonic() and not session.login.page.is_closed():
                return _BUSY
            await _finish(session)
        session = await browser.session_for(uid, is_admin, key)
        return await _probe(session, merchant)
    if not session:
        if mode != "open":
            return _EXPIRED
        session = await browser.session_for(uid, is_admin, key)
    login = session.login
    if login and (login.until <= monotonic() or login.page.is_closed()):
        await _finish(session)
        if mode != "open":
            return _EXPIRED
        session = await browser.session_for(uid, is_admin, key)
        login = None
    if login and (login.uid != uid or login.window != window):
        return _BUSY
    if not login and mode != "open":
        return _EXPIRED
    if mode == "close":
        await _finish(session)
        return {"closed": True}
    if not login:
        page = await session.context.new_page()
        login = session.login = Login(uid, window, page, monotonic() + 300)
        try:
            await page.goto(_PANEL if merchant else _PASSPORT, wait_until="domcontentloaded", timeout=16000)
        except (Error, asyncio.CancelledError):
            await _finish(session)
            raise
    page = login.page
    try:
        if await _authenticated(page, merchant):
            await _finish(session)
            return {"loggedIn": True}
        if merchant and moves:
            for point in moves:
                await merchant_verification.interact(login, point, None)
        if merchant and (digit is not None or pointer):
            await merchant_verification.interact(login, pointer, digit)
        if streaming and (moves or digit is not None or pointer):
            return {"accepted": True}
        return await _frame(login, merchant, streaming=streaming)
    except Error:
        if page.is_closed():
            return _EXPIRED
        if login is session.login:
            return {"waiting": True}
        raise
