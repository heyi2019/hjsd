"""WEIBO-13 ERP 进程内铺货任务、权限、隔离和敏感字段。"""
import pytest
from fastapi import BackgroundTasks

from app.workbench.weibo_publisher import browser

pytestmark = pytest.mark.integration
URL = "/api/workbench/weibo/commands"


@pytest.fixture(autouse=True)
def isolated_profiles(monkeypatch, tmp_path):
    # 测试绝不能把命令编号或验证码路由到开发服务。
    monkeypatch.setattr(browser, "_PROFILES", tmp_path)


@pytest.fixture()
def calls(monkeypatch):
    seen = []

    async def run(user, *, command, progress, **kwargs):
        seen.append(command)
        progress({"message": "已读取"})
        return {"ok": True, "result": {"count": 2}}

    monkeypatch.setattr(browser, "run", run)
    return seen


def test_weibo_commands_require_permission(client, viewer_headers):
    assert client.post(URL, json={"action": "collect"}).status_code == 401
    assert client.get(URL, headers=viewer_headers).status_code == 403
    assert client.post(URL + "/login-view", headers=viewer_headers, json={"platform": "weibo"}).status_code == 403
    assert client.post(URL, headers=viewer_headers, json={"action": "collect"}).status_code == 403


def test_weibo_command_claim_progress_finish(seeded_client, headers, calls):
    client = seeded_client
    created = client.post(URL, headers=headers, json={"action": "collect", "payload": {"pages": 2}})
    assert created.status_code == 200, created.text
    row = client.get(URL, headers=headers).json()["items"][0]
    assert row["status"] == "SUCCEEDED" and row["attempt"] == 1
    assert row["progress"] == {"message": "已读取"}
    assert row["result"] == {"count": 2}
    assert calls == [{"id": row["id"], "action": "collect", "payload": {"pages": 2}}]


def test_weibo_command_no_duplicate_queued(seeded_client, headers, monkeypatch):
    tasks = []
    monkeypatch.setattr(BackgroundTasks, "add_task", lambda self, *args: tasks.append(args))
    body = {"action": "syncPrice", "payload": {"pages": 1}}
    first = seeded_client.post(URL, headers=headers, json=body)
    second = seeded_client.post(URL, headers=headers, json=body)
    assert first.json()["id"] == second.json()["id"]
    assert len(tasks) == 1


def test_weibo_command_lease_protection_and_cancel(seeded_client, headers, monkeypatch):
    monkeypatch.setattr(BackgroundTasks, "add_task", lambda *args: None)
    client = seeded_client
    cid = client.post(URL, headers=headers, json={"action": "enqueue"}).json()["id"]
    assert client.get(URL + "/worker", headers=headers).status_code == 404
    for path in ("/claim", f"/{cid}/progress", f"/{cid}/finish"):
        assert client.post(URL + path, headers=headers, json={}).status_code == 404
    assert client.post(f"{URL}/{cid}/cancel", headers=headers).json()["status"] == "CANCELLED"


def test_weibo_command_isolated_per_account(seeded_client, seeded_db, headers, operator_headers, calls):
    from app.domain.users import CustomRole
    seeded_db.merge(CustomRole(code="OPERATOR", name="命令测试", permissions=["weibo.use"]))
    seeded_db.flush()
    client = seeded_client
    client.post(URL, headers=headers, json={"action": "collect", "payload": {"pages": 1}})
    assert client.get(URL, headers=operator_headers).json()["items"] == []


def test_weibo_login_otp_never_persisted(seeded_client, seeded_db, headers, calls):
    from app.domain.weibo import WeiboCommand
    for action in ("loginMerchant", "openLogin", "sendSms", "weiboQr"):
        created = seeded_client.post(URL, headers=headers, json={"action": action, "payload": {}})
        assert created.status_code == 422
    assert seeded_db.query(WeiboCommand).count() == 0 and not calls
    for extra in ({"url": "https://example.com"}, {"key": "A"}, {"otp": "123456"}):
        request = {"platform": "merchant", "mode": "open", "window": "a" * 32, **extra}
        assert seeded_client.post(URL + "/login-view", headers=headers, json=request).status_code == 422


def test_weibo_backend_browser_enqueue(seeded_client, headers, monkeypatch, tmp_path):
    """真实无头浏览器离线生成文案、入队并回读，禁止未经确认发布。"""
    monkeypatch.setattr(browser, "_PROFILES", tmp_path)
    original = browser.run

    async def isolated(user, **kwargs):
        try:
            return await original(user, **kwargs)
        finally:
            await browser.close(user.id)

    monkeypatch.setattr(browser, "run", isolated)

    def execute(action, payload):
        created = seeded_client.post(URL, headers=headers, json={"action": action, "payload": payload})
        assert created.status_code == 200, created.text
        return seeded_client.get(URL, headers=headers).json()["items"][0]

    image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
    collage = execute("collage", {"items": [{"src": image}]})
    assert collage["result"]["image"].startswith("data:image/jpeg;")
    history = seeded_client.get(URL, params={"summary": True}, headers=headers).json()["items"]
    assert history[0]["payload"] == {} and "result" not in history[0]
    assert seeded_client.get(URL, params={"command_id": -1}, headers=headers).json()["items"] == []
    assert seeded_client.get(URL, params={"command_id": collage["id"]}, headers=headers).json()["items"] == [collage]
    draft = {"code": "YYW001", "goods": "12345678", "price": "123", "facts": "测试"}
    draft["copy"] = execute("generateCopy", draft)["result"]["copy"]
    result = execute("enqueue", {"draft": draft, "urls": ["https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586"],
                                 "images": [collage["result"]["image"]]})
    assert result["status"] == "SUCCEEDED", result
    state = seeded_client.get("/api/workbench/weibo/state", headers=headers).json()
    assert state["jobs"][0]["code"] == "YYW001"
    assert state["assets"][0]["storageKey"] == state["jobs"][0]["batch"]
    empty = execute("collect", {"existing": True, "pages": 1, "filters": {}})
    assert empty["status"] == "SUCCEEDED", empty
    assert execute("publish", {"revision": state["revision"]})["status"] == "FAILED"


def test_weibo_collection_timer_only_uses_enabled_future_slots():
    from datetime import datetime

    from app.workbench.weibo_publisher.schedule import next_time

    now = datetime(2026, 12, 20, 10, 30)
    plan = {"enabled": True, "times": ["09:00", "11:15", "25:00"]}
    assert next_time(plan, now) == datetime(2026, 12, 20, 11, 15)
    assert next_time(plan, now.replace(hour=12)) == datetime(2026, 12, 21, 9)
    assert next_time({**plan, "enabled": False}, now) is None


def test_weibo_multi_process_session_reuses_account_tab(monkeypatch, tmp_path):
    """另一 ERP 进程提交同账号动作时仍由原会话处理，且不会并行使用该标签。"""
    import asyncio
    import os
    import sys

    from app.workbench.weibo_publisher import sessions

    monkeypatch.setattr(browser, "_PROFILES", tmp_path)
    monkeypatch.setattr(browser, "active", lambda uid: True)
    script = """
import asyncio
from app.workbench.weibo_publisher.sessions import route
async def unexpected(*args):
    raise AssertionError("同账号不应在第二个进程新建浏览器")
async def main():
    await asyncio.gather(route(7, 2, {}, unexpected), route(7, 3, {}, unexpected))
    view = await route(7, None, {"uid": 7}, unexpected)
    assert view == {"puzzle": "x" * 160000}
asyncio.run(main())
"""

    async def check():
        calls = []
        busy = False

        async def handle(cid, private):
            nonlocal busy
            assert not busy
            busy = True
            await asyncio.sleep(0.02)
            busy = False
            if cid is None:
                assert private == {"uid": 7}
                return {"puzzle": "x" * 160000}
            calls.append(cid)

        try:
            await sessions.route(7, 1, {}, handle)
            child = await asyncio.create_subprocess_exec(
                sys.executable, "-c", script, env={**os.environ, "WEIBO_PROFILE_DIR": str(tmp_path)})
            assert await asyncio.wait_for(child.wait(), 15) == 0
            assert sorted(calls) == [1, 2, 3]
        finally:
            await sessions.shutdown()
        assert not (sessions._directory() / "7.sock").exists()

    asyncio.run(check())


def test_weibo_scheduled_slot_deduplicates_after_completion(seeded_db, calls):
    """多个进程恢复同一计划，首个采集即使已结束也不可重复提交。"""
    import asyncio
    from app.core.security import DEV_USERS
    from app.workbench.weibo_publisher import commands

    for slot in ("2026-12-20T09:00", "2026-12-20T09:00", "2026-12-20T11:00"):
        tasks = BackgroundTasks()
        commands.submit(seeded_db, DEV_USERS["admin"], "collect", {"fresh": True}, tasks, scheduled_slot=slot)
        asyncio.run(tasks())
    assert len(calls) == 2


def test_weibo_shared_merchant_personal_queue_and_login(
        seeded_client, seeded_db, headers, operator_headers, monkeypatch):
    """两人复用商户登录，验证码、微博和入队结果互不串号。所有站点请求都由测试响应。"""
    from io import BytesIO
    from urllib.parse import urlsplit

    from PIL import Image

    from app.domain.users import CustomRole
    from app.workbench.weibo_publisher import sessions

    seeded_db.merge(CustomRole(code="OPERATOR", name="命令测试", permissions=["weibo.use"]))
    seeded_db.flush()
    image = BytesIO()
    Image.new("RGB", (640, 360), "#102c52").save(image, "PNG")

    async def site(route):
        url = urlsplit(route.request.url)
        if url.hostname in {"file.hswlkj.com", "v2.qr.weibo.cn"}:
            return await route.fulfill(content_type="image/png", body=image.getvalue(),
                                       headers={"Access-Control-Allow-Origin": "*"})
        if url.hostname == "passport.weibo.com":
            html = '<img style="margin:160px;width:140px;height:140px" src="https://v2.qr.weibo.cn/test">'
        elif url.hostname == "weibo.com":
            html = """<title>王者荣耀交易超话-微博超话社区</title>
                <div class="_publish_btn_test" onclick="document.querySelector('dialog').showModal()">发帖</div>
                <dialog class="woo-modal-main">
                <div class="wbpro-layer-tit-text">发布到<span class="_stitle_test">王者荣耀交易</span></div>
                <textarea>#王者荣耀交易[超话]#</textarea>
                <label class="woo-checkbox-main"><input type=checkbox checked>同步到微博</label>
                <input type=file accept="image/*" multiple hidden onchange="for(const f of this.files){
                    const i=new Image(); i.src=window.URL.createObjectURL(f); i.className='preview'; this.after(i)}">
                <button onclick="localStorage.setItem('sent','1')">发送</button></dialog>"""
        elif url.path == "/u/login" or (url.path == "/panel" and
                                       "test_login=1" not in (await route.request.header_value("cookie") or "")):
            html = """<script>history.replaceState(null,'','/u/login')</script>
                <form><input type=number style="position:absolute;top:0;left:0;width:300px;height:60px">
                <div class="Login__protocol">用户协议</div>
                <button type=button style="position:absolute;top:100px;left:0;width:300px;height:60px"
                onclick="document.cookie='test_login=1;path=/';location.href='/panel'">登录</button></form>"""
        elif url.path == "/panel":
            html = """<a href="#" onclick="document.getElementById('trade').hidden=false"><span>氪金联盟</span></a>
                <a id="trade" hidden onclick="document.getElementById('stock').hidden=false"><span>商户间交易</span></a>
                <a id="stock" hidden onclick="document.querySelector('iframe').src='/account/recycle_warehouse/index/kr'">号库提号</a>
                <iframe src="about:blank"></iframe>"""
        elif url.path.endswith("/index/kr") and not url.query:
            html = '<a href="?game_id=1">王者荣耀</a>'
        elif url.path.endswith("/index/kr"):
            html = """<table><thead><tr><th>商品编号</th><th>游戏</th><th>标题</th>
                <th>商户提货价(折扣后)</th><th>状态</th></tr></thead><tbody>
                <tr><td>31326891</td><td>王者荣耀/苹果QQ/默认服</td>
                <td><a title="贵族10 120英雄 300皮肤" href="/account/recycle_warehouse/kr_detail/31326891">
                详情</a></td><td>1350</td><td>已上架</td></tr></tbody></table>"""
        elif url.path.endswith("/kr_detail/31326891"):
            html = """<table><tr><td>游戏截图</td><td><img src="https://file.hswlkj.com/1.png">
                <img src="https://file.hswlkj.com/2.png"></td></tr></table>"""
        else:
            return await route.abort()
        await route.fulfill(content_type="text/html", body="<meta charset=utf-8>" + html)

    original = browser.session_for

    async def offline(uid, is_admin, key):
        new = not browser.active(key)
        session = await original(uid, is_admin, key)
        if new:
            await session.context.route("**/*", site)
        return session

    monkeypatch.setattr(browser, "session_for", offline)

    def view(actor, platform, mode="open", window="a", **input_data):
        payload = {"platform": platform, "window": window * 32, "mode": mode, **input_data}
        response = seeded_client.post(URL + "/login-view", headers=actor, json=payload)
        assert response.status_code == 200
        assert "no-store" in response.headers["Cache-Control"]
        return response.json()

    def execute(actor, action, payload=None, status="SUCCEEDED"):
        created = seeded_client.post(URL, headers=actor, json={"action": action, "payload": payload or {}})
        assert created.status_code == 200, created.text
        row = seeded_client.get(URL, headers=actor, params={"command_id": created.json()["id"]}).json()["items"][0]
        assert row["status"] == status, row.get("error")
        return row.get("result")

    def state(actor):
        return seeded_client.get("/api/workbench/weibo/state", headers=actor).json()

    try:
        assert view(headers, "merchant", "status") == {"loggedIn": False}
        merchant = view(headers, "merchant")
        assert merchant.get("image", "").startswith("data:image/jpeg;"), merchant.get("error")
        assert seeded_client.get(URL, headers=headers).json()["items"] == []
        assert "error" in view(operator_headers, "merchant", "status")
        assert "error" in view(operator_headers, "merchant", "check")
        assert "error" in view(operator_headers, "merchant", "close")
        assert "error" in view(headers, "merchant", "check", "b")
        execute(operator_headers, "collect", {"pages": 1}, "FAILED")

        def click(y):
            for kind in ("down", "up"):
                view(headers, "merchant", "check", pointer={"kind": kind, "x": 0.1, "y": y})

        view(headers, "merchant", "check", pointer={"kind": "down", "x": 0.1, "y": 0.04})
        page = browser._sessions[browser.MERCHANT][1].login.page
        seeded_client.portal.call(page.evaluate, """() => {
            window.positions = [];
            document.onmousemove = e => window.positions.push(e.clientX);
        }""")
        view(headers, "merchant", "check", moves=[{"kind": "move", "x": x, "y": 0.04} for x in (0.11, 0.12)])
        positions = seeded_client.portal.call(page.evaluate, "window.positions")
        assert len(positions) == 2 and positions[0] < positions[1]
        view(headers, "merchant", "check", pointer={"kind": "up", "x": 0.12, "y": 0.04})
        click(0.04)
        view(headers, "merchant", "check", key="7")
        page = browser._sessions[browser.MERCHANT][1].login.page
        assert seeded_client.portal.call(page.input_value, "input") == "7"
        click(0.18)
        if browser._sessions[browser.MERCHANT][1].login:
            assert view(headers, "merchant", "check") == {"loggedIn": True}
        assert view(operator_headers, "merchant", "status") == {"loggedIn": True}
        assert view(operator_headers, "merchant") == {"loggedIn": True}
        result = execute(operator_headers, "collect", {
            "pages": 1, "fresh": True, "batch": True, "markup": {"mode": "percent", "markup": "10"},
            "topics": "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586"})
        mine = state(operator_headers)
        assert mine["captures"], result
        shared = seeded_client.get("/api/workbench/weibo/products", headers=headers).json()["items"]
        assert any(item["goods"] == "31326891" and item["capture"]["cost"] == "1350.00" for item in shared)
        assert mine["jobs"], mine["captures"]
        assert mine["jobs"][0]["price"] == "1485.00"
        assert not state(headers)["captures"] and not state(headers)["jobs"]

        # 由日程调度入口执行同一时段两次，验证只生成一条采集任务，且不进入发布队列。
        from sqlalchemy.orm import sessionmaker
        from app.domain.weibo import WeiboSetting
        from app.workbench.weibo_publisher import schedule

        factory = sessionmaker(bind=seeded_db.get_bind())
        monkeypatch.setattr(schedule, "get_session_factory", lambda: factory)
        plan = {"enabled": True, "times": ["09:00"], "pages": 1, "filters": {}}
        seeded_db.merge(WeiboSetting(user_id=1, collection_plan=plan))
        seeded_db.commit()
        for _ in range(2):
            tasks = schedule._submit(1, plan, "2026-12-20T09:00:00+08:00")
            assert tasks is not None
            seeded_client.portal.call(tasks)
        scheduled = seeded_client.get(URL, headers=headers).json()["items"]
        assert len(scheduled) == 1 and scheduled[0]["action"] == "collect"
        assert scheduled[0]["status"] == "SUCCEEDED", scheduled[0]["error"]
        automatic = state(headers)
        assert not automatic["jobs"] and len(automatic["captures"]) == 1
        assert automatic["captures"][0]["payload"]["count"] == 2
        assert "新增 1" in automatic["settings"]["collectionReport"]
        for actor in (headers, operator_headers):
            assert view(actor, "weibo")["image"].startswith("data:image/jpeg;")
        personal = browser._sessions[2][1]
        admin = browser._sessions[1][1]
        assert admin.context is not personal.context
        seeded_client.portal.call(admin.login.page.goto, "https://weibo.com/")
        seeded_client.portal.call(admin.login.page.evaluate,
                                  """document.body.innerHTML='<a class="avatar" href="/u/123">我</a>'""")
        assert view(headers, "weibo", "check") == {"loggedIn": True}
        assert view(operator_headers, "weibo", "check")["image"].startswith("data:image/jpeg;")
        assert view(operator_headers, "weibo", "close") == {"closed": True}
        assert "error" in view(operator_headers, "weibo", "check")
        execute(operator_headers, "publish", {"preview": True, "revision": mine["revision"]})
        assert state(operator_headers)["jobs"][0]["status"] == "preview"
        assert not seeded_client.portal.call(personal.pages[1].evaluate, "localStorage.getItem('sent')")
    finally:
        seeded_client.portal.call(sessions.shutdown)


def test_weibo_cloud_login_survives_browser_restart(monkeypatch):
    """云端浏览器重启后，持久授权仍可供另一成员使用。"""
    import asyncio
    from app.workbench.weibo_publisher import login_view

    original = browser.session_for

    async def offline(uid, is_admin, key):
        new = not browser.active(key)
        session = await original(uid, is_admin, key)
        if new:

            async def site(route):
                if "demo=1" in (await route.request.header_value("cookie") or ""):
                    return await route.fulfill(content_type="text/html", body='<iframe class="admin-iframe"></iframe>')
                return await route.fulfill(content_type="text/html", body="""
                    <script>history.replaceState(null, '', '/u/login')</script>
                    <button onclick="document.cookie='demo=1;Max-Age=300;path=/';location.href='/panel'">login</button>
                """)

            await session.context.route("**/*", site)
        return session

    monkeypatch.setattr(browser, "session_for", offline)

    async def check():
        key = browser.MERCHANT
        try:
            assert "image" in await login_view.render(key, 1, True, "open", "a" * 32)
            current = browser._sessions[key][1]
            await current.login.page.locator("button").click()
            await current.login.page.wait_for_url("https://kejinlianmeng.com/panel")
            await current.login.page.set_content("<p>正在加载</p>")
            assert await login_view.render(key, 1, True, "check", "a" * 32) == {"waiting": True}
            await current.login.page.reload()
            assert await login_view.render(key, 1, True, "check", "a" * 32) == {"loggedIn": True}
            await browser.close(key)
            assert await login_view.render(key, 2, False, "status", "b" * 32) == {"loggedIn": True}
            assert browser._sessions[key][1] is not current
        finally:
            await browser.close(key)

    asyncio.run(check())

def test_weibo_local_chrome_only_opens_fixed_sites(monkeypatch):
    from types import SimpleNamespace
    from starlette.requests import Request

    from app.core.errors import PermissionDenied
    from app.workbench.weibo_publisher import router, schemas

    opened = []
    config = SimpleNamespace(is_development=True)
    monkeypatch.setattr(router, "get_settings", lambda: config)
    monkeypatch.setattr(router, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(router.subprocess, "run", lambda args, **kw: opened.append(args))

    def launch(platform, origin=b"http://127.0.0.1:5188", host="127.0.0.1"):
        request = Request({"type": "http", "client": (host, 1234), "headers": [(b"origin", origin)]})
        return router.open_website(schemas.WebsiteRequest(platform=platform), request, None)

    for platform in ("merchant", "weibo"):
        assert launch(platform) == {"opened": True}
    with pytest.raises(PermissionDenied):
        launch("merchant", origin=b"https://other.example")
    with pytest.raises(PermissionDenied):
        launch("merchant", host="192.0.2.1")
    config.is_development = False
    with pytest.raises(PermissionDenied):
        launch("merchant")
    assert opened == [["/usr/bin/open", "-b", "com.google.Chrome", url]
                      for url in ("https://kejinlianmeng.com/panel", "https://weibo.com/")]
    assert not browser.active(browser.MERCHANT)


def test_weibo_rejects_old_native_mode_and_arbitrary_website(seeded_client, headers, viewer_headers):
    assert seeded_client.post(URL + "/open-website", headers=viewer_headers, json={"platform": "merchant"}).status_code == 403
    assert seeded_client.post(URL + "/open-website", headers=headers, json={
        "platform": "merchant", "url": "https://other.example"}).status_code == 422
    assert seeded_client.post(URL + "/login-view", headers=headers, json={
        "platform": "merchant", "mode": "open", "remote": False, "window": "a"*32}).status_code == 422
