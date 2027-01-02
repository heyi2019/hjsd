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
        for existing in (True, False):
            denied = seeded_client.post(URL, headers=operator_headers, json={
                "action": "collect", "payload": {"batch": True, "existing": existing}})
            assert denied.status_code == 422
        result = execute(operator_headers, "collect", {"pages": 1, "fresh": True})
        mine = state(operator_headers)
        assert mine["captures"], result
        shared = seeded_client.get("/api/workbench/weibo/products", headers=headers).json()["items"]
        assert any(item["goods"] == "31326891" and item["capture"]["cost"] == "1350.00" for item in shared)
        assert not mine["jobs"]
        item = {"goods": "31326891", "code": "YYW001", "price": "1485.00", "selected": [0, 1],
                "current": True, "decision": "已通过", "text": "¥1485.00 ｜ YYW001 王者荣耀"}
        saved = seeded_client.put("/api/workbench/weibo/state/reviews", headers=operator_headers,
                                  json={"revision": mine["revision"], "items": [item]})
        assert saved.status_code == 200, saved.text
        execute(operator_headers, "enqueueReviewed", {
            "revision": mine["revision"], "items": [{"goods": item["goods"], "version": saved.json()["version"]}],
            "topics": "https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586"})
        mine = state(operator_headers)
        assert mine["jobs"], mine["captures"]
        assert mine["jobs"][0]["price"] == "1485.00"
        assert not state(headers)["captures"] and not state(headers)["jobs"]

        # 由日程调度入口执行同一时段两次，验证只生成一条采集任务，且不进入发布队列。
        from sqlalchemy.orm import sessionmaker
        from app.domain.weibo import WeiboSetting
        from app.workbench.weibo_publisher import schedule

        factory = sessionmaker(bind=seeded_db.get_bind())
        monkeypatch.setattr(schedule, "get_session_factory", lambda: factory)
        plan = {"enabled": True, "times": ["09:00"], "pages": 1, "filters": {},
                "autoApprove": True, "pricing": {"mode": "fixed", "fixed": "18.50"}}
        setting = seeded_db.query(WeiboSetting).filter_by(user_id=1, team_id=None).one_or_none()
        if setting is None:
            setting = WeiboSetting(user_id=1)
            seeded_db.add(setting)
        setting.collection_plan = plan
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
        summary = seeded_client.get(URL, params={"summary": True}, headers=headers).json()["items"][0]
        assert "自动通过 1 件，待人工核对 0 件" in summary["result"]["message"]
        assert scheduled[0]["result"]["message"] == summary["result"]["message"]
        review_url = "/api/workbench/weibo/state/reviews"
        reviewed = seeded_client.get(review_url, headers=headers).json()["items"]
        assert len(reviewed) == 1 and reviewed[0]["decision"] == "已通过"
        assert reviewed[0]["selected"] == [0, 1] and reviewed[0]["price"] == "1368.50"
        assert "¥1368.50" in reviewed[0]["text"] and "31326891" not in reviewed[0]["text"]
        assert automatic["settings"]["nextCode"] == "YYW001"
        assert seeded_client.get(review_url, headers=operator_headers).json()["items"][0]["price"] == "1485.00"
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


def test_weibo_login_stream_rejects_cross_origin_and_bad_scope(
        seeded_client, monkeypatch, seeded_db):
    from starlette.websockets import WebSocketDisconnect
    from sqlalchemy.orm import sessionmaker
    from app.workbench.weibo_publisher import login_stream

    maker = sessionmaker(bind=seeded_db.get_bind())
    monkeypatch.setattr(login_stream, "get_session_factory", lambda: maker)
    path = URL + "/login-stream"
    origin = {"origin": "https://testserver"}
    with pytest.raises(WebSocketDisconnect), seeded_client.websocket_connect(
            path, headers={"origin": "https://other.invalid"}):
        pytest.fail("跨站连接不得建立")
    with pytest.raises(WebSocketDisconnect), seeded_client.websocket_connect(path + "?token=invalid", headers=origin):
        pytest.fail("不得通过 URL 传递凭证")
    for token, dev in [(None, "admin"), ("invalid", None)]:
        with seeded_client.websocket_connect(path, headers=origin) as ws:
            ws.send_json({"window": "b" * 32, "token": token, "devUser": dev})
            with pytest.raises(WebSocketDisconnect) as denied:
                ws.receive_json()
            assert denied.value.code == 1008
    with seeded_client.websocket_connect(path, headers={"origin": "http://localhost:5188", "host": "localhost:5188"}) as ws:
        ws.send_json({"window": "b" * 32, "token": None, "devUser": "viewer"})
        with pytest.raises(WebSocketDisconnect) as denied:
            ws.receive_json()
        assert denied.value.code == 1008
    for data in [{"action": "publish"}, {"key": "x"}, {"pointer": {"kind": "down", "x": 2, "y": 0}},
                 {"key": "1", "window": "c" * 32}, {"moves": [{"kind": "up", "x": 0, "y": 0}]}]:
        with pytest.raises(ValueError):
            login_stream._input("a" * 32, data)


def test_weibo_login_stream_slow_frames_do_not_block_input(
        seeded_client, seeded_db, admin_token_headers, monkeypatch):
    import threading
    from base64 import b64encode
    from sqlalchemy.orm import sessionmaker
    from app.workbench.weibo_publisher import login_stream

    maker = sessionmaker(bind=seeded_db.get_bind())
    monkeypatch.setattr(login_stream, "get_session_factory", lambda: maker)
    keys, pictures = [], []
    done = threading.Event()

    async def render(bind, key, user, request, *, streaming):
        assert streaming and request.window == "d" * 32 and key == browser.MERCHANT
        assert request.platform == "merchant" and request.mode == "check" and user.has("weibo.use")
        if request.key:
            keys.append(request.key)
            if len(keys) == 5:
                done.set()
            return {"accepted": True}
        if len(pictures) == 3:
            return {"loggedIn": True}
        pictures.append(len(pictures))
        return {"image": "data:image/jpeg;base64," + b64encode(bytes(pictures)).decode()}

    monkeypatch.setattr(login_stream.commands, "render_view", render)
    with seeded_client.websocket_connect(URL + "/login-stream", headers={"origin": "https://testserver"}) as ws:
        ws.send_json({"window": "d" * 32, "token": admin_token_headers["Authorization"].split()[1], "devUser": None})
        assert ws.receive_json() == {"ready": True}
        assert ws.receive_bytes() == bytes([0])
        ws.send_json({"key": "1"})
        assert ws.receive_bytes() == bytes([0, 1])
        # 浏览器没有确认任何画面，仍可顺序收完后续按键，且最多占用两帧。
        for key in ["2", "Backspace", "3", "4"]:
            ws.send_json({"key": key})
        assert done.wait(2)
        assert keys == ["1", "2", "Backspace", "3", "4"] and len(pictures) == 2
        ws.send_json({"ack": True})
        assert ws.receive_bytes() == bytes([0, 1, 2])
        ws.send_json({"ack": True})
        assert ws.receive_json() == {"loggedIn": True}
        assert ws.receive()["type"] == "websocket.close"


def test_weibo_login_stream_real_browser_window_isolation(seeded_client, headers, monkeypatch, seeded_db):
    """浏览器仅载入合成登录页，确认窗口隔离、二进制帧和手动输入回读。"""
    from sqlalchemy.orm import sessionmaker
    from app.workbench.weibo_publisher import login_stream, sessions

    maker = sessionmaker(bind=seeded_db.get_bind())
    monkeypatch.setattr(login_stream, "get_session_factory", lambda: maker)
    original = browser.session_for

    async def site(route):
        await route.fulfill(content_type="text/html", body="""<script>history.replaceState(null,'','/u/login')</script>
          <form><input type=number style="position:absolute;top:0;left:0;width:300px;height:60px"
          oninput="if(this.value==='12'){history.replaceState(null,'','/panel');
          document.body.innerHTML='<iframe class=admin-iframe></iframe>'}">
          <div class="Login__protocol">test</div></form>""")

    async def offline(uid, is_admin, key):
        session = await original(uid, is_admin, key)
        await session.context.route("**/*", site)
        return session

    monkeypatch.setattr(browser, "session_for", offline)
    origin = {"origin": "http://localhost:5188", "host": "localhost:5188"}
    path = URL + "/login-stream"
    try:
        response = seeded_client.post(URL + "/login-view", headers=headers, json={
            "platform": "merchant", "mode": "open", "window": "d" * 32})
        assert "image" in response.json()
        with seeded_client.websocket_connect(path, headers=origin) as ws:
            ws.send_json({"window": "a" * 32, "token": None, "devUser": "admin"})
            assert ws.receive_json() == {"ready": True}
            assert "error" in ws.receive_json()
            assert ws.receive()["type"] == "websocket.close"
        with seeded_client.websocket_connect(path, headers=origin) as ws:
            ws.send_json({"window": "d" * 32, "token": None, "devUser": "admin"})
            assert ws.receive_json() == {"ready": True}
            assert ws.receive_bytes().startswith(b"\xff\xd8")
            ws.send_json({"ack": True})
            for kind in ("down", "up"):
                ws.send_json({"pointer": {"kind": kind, "x": 0.1, "y": 0.04}})
            ws.send_json({"key": "1"})
            ws.send_json({"key": "2"})
            for _ in range(5):
                msg = ws.receive()
                if msg.get("text"):
                    assert msg["text"] == '{"loggedIn":true}'
                    break
                assert msg.get("bytes")
                ws.send_json({"ack": True})
            else:
                pytest.fail("未收到登录完成通知")
            assert ws.receive()["type"] == "websocket.close"
    finally:
        seeded_client.portal.call(sessions.shutdown)


def test_weibo_chrome_page_only_merges_prices(seeded_client, headers, viewer_headers):
    client = seeded_client
    base = "/api/workbench/weibo"
    path = base + "/state/chrome-page"

    def state():
        return client.get(base + "/state", headers=headers).json()

    before = state()
    row = {"goods": "123456", "cost": "51.30"}
    body = {"revision": before["revision"], "items": [row]}
    assert client.post(path, headers=viewer_headers, json=body).status_code == 403
    for invalid in [[row, row], [{**row, "cost": "0"}], [{**row, "token": "invalid"}], []]:
        assert client.post(path, headers=headers, json={**body, "items": invalid}).status_code == 422
    assert client.post(path, headers=headers, json=body).json()["count"] == 1
    assert client.post(path, headers=headers, json=body).status_code == 409
    updated = state()
    row["cost"] = "56.00"
    body["revision"] = updated["revision"]
    assert client.post(path, headers=headers, json=body).json()["count"] == 1
    after = state()
    assert len(after["captures"]) == 1 and after["captures"][0]["payload"]["cost"] == "56.00"
    for key in ("jobs", "archives", "assets", "settings"):
        assert after[key] == before[key]
    shared = client.get(base + "/products", headers=headers).json()["items"][0]
    assert shared["capture"]["cost"] == "56.00" and shared["capture"]["game"] == "王者荣耀"
    assert not client.get(URL, headers=headers).json()["items"]


def test_weibo_chrome_details_keep_images_private_and_reject_mismatch(seeded_client, headers, seeded_db):
    from base64 import b64encode
    from io import BytesIO
    from PIL import Image

    base = "/api/workbench/weibo"
    client = seeded_client
    buffer = BytesIO()
    Image.new("RGB", (640, 320), "#2040a0").save(buffer, "JPEG")
    image = "data:image/jpeg;base64," + b64encode(buffer.getvalue()).decode()
    row = {"goods": "12345678", "camp": "123456", "title": "英雄皮肤资料", "game": "王者荣耀/安卓QQ",
           "original": "120", "cost": "101", "display": "128", "listedAt": "2026-12-20 18:50",
           "filtered": 2, "images": [image]}

    def state():
        return client.get(base + "/state", headers=headers).json()

    def submit(changes, revision):
        return client.post(base + "/state/chrome-page", headers=headers,
                           json={"items": [{**row, **changes}], "revision": revision})

    first = submit({}, state()["revision"]).json()
    revision = first["revision"]
    assert submit({"images": ["data:image/jpeg;base64,bm90"]}, revision).status_code == 422
    assert submit({"camp": "888888"}, revision).status_code == 409
    saved = state()
    assert saved["revision"] == revision and not saved["jobs"] and not saved["settings"]["collectionPlan"]
    assert saved["assets"] == [{"storageKey": "shots:12345678", "images": [image]}]
    payload = saved["captures"][0]["payload"]
    assert payload["count"] == 1 and payload["total"] == 3 and "英雄皮肤资料" in payload["facts"]
    shared = client.get(base + "/products", headers=headers).json()["items"][0]["capture"]
    assert shared["original"] == "120.00" and shared["display"] == "128.00"
    assert shared["listedAt"] == row["listedAt"] and "images" not in shared and "facts" not in shared
    reviews = base + "/state/reviews"
    draft = {"goods": row["goods"], "code": "YYW001", "price": "111.10", "selected": [0],
             "text": "¥111.10 ｜ YYW001 王者荣耀", "current": True, "decision": "已通过"}
    assert client.put(reviews, headers=headers, json={"revision": revision, "items": [draft]}).status_code == 200
    from app.domain.weibo import WeiboCommand
    task = WeiboCommand(user_id=1, action="collect", status="SUCCEEDED", payload={}, result={
        "reviewGroups": [{"label": "价格缺失或变动", "goods": [row["goods"]]}]})
    seeded_db.add(task)
    seeded_db.flush()
    retry = {"task": task.id, "label": "价格缺失或变动"}
    seeded_db.commit()

    def recollect(rev, **changes):
        return client.post(base + "/state/chrome-page", headers=headers, json={
            "revision": rev, "retry": retry, "items": [{**row, "cost": "103", **changes}]})

    assert recollect(revision, images=[]).status_code == 422
    assert recollect(revision, goods="87654321").status_code == 409
    assert recollect(revision).status_code == 409
    same = submit({}, revision).json()
    assert client.get(reviews, headers=headers).json()["items"][0]["text"] == draft["text"]
    assert submit({"cost": "102"}, same["revision"]).status_code == 200
    assert client.get(reviews, headers=headers).json()["items"] == []
    current = state()["revision"]
    assert recollect(current, camp=None).status_code == 409
    assert recollect(current).status_code == 200
    assert recollect(current).status_code == 409
    assert state()["captures"][0]["payload"]["cost"] == "103.00" and not state()["jobs"]


def test_weibo_reviewed_queue_saved_only_atomic_and_no_publish(seeded_client, headers, monkeypatch):
    from base64 import b64encode
    from io import BytesIO
    from PIL import Image

    original = browser.run

    async def isolated(user, **kwargs):
        assert kwargs["command"]["action"] == "enqueueReviewed"
        try:
            return await original(user, **kwargs)
        finally:
            await browser.close(user.id)

    monkeypatch.setattr(browser, "run", isolated)
    client = seeded_client
    path = "/api/workbench/weibo/state"

    def state():
        return client.get(path, headers=headers).json()

    buffer = BytesIO()
    Image.new("RGB", (640, 320), "#2040a0").save(buffer, "JPEG")
    image = "data:image/jpeg;base64," + b64encode(buffer.getvalue()).decode()
    rows = [{"goods": str(900000 + i), "game": "王者荣耀", "title": "王者荣耀 120英雄",
             "images": [image, image], "cost": "100"} for i in range(3)]
    revision = client.post(path + "/chrome-page", headers=headers, json={
        "revision": state()["revision"], "items": rows}).json()["revision"]
    drafts = [{"goods": row["goods"], "code": f"YYW00{i}", "text": f"¥110.00 ｜ YYW00{i} 王者荣耀",
               "price": "110.00", "current": i == 1, "selected": [0, 1],
               "decision": "已通过" if i == 1 else "需修改"} for i, row in enumerate(rows, 1)]
    version = client.put(path + "/reviews", headers=headers, json={"revision": revision, "items": drafts}).json()["version"]
    refs = [{"goods": row["goods"], "version": version} for row in rows]
    topic = "https://weibo.com/p/100808" + "a" * 32

    def run(items, rev=revision):
        payload = {"revision": rev, "items": items, "topics": topic + "\n" + topic + "\n" + topic[:-1] + "b"}
        receipt = client.post(URL, headers=headers, json={"action": "enqueueReviewed", "payload": payload})
        assert receipt.status_code == 200, receipt.text
        return client.get(URL, headers=headers, params={"command_id": receipt.json()["id"]}).json()["items"][0]

    assert run(refs)["status"] == "FAILED"
    assert not state()["jobs"]
    result = run(refs[:1])
    assert result["status"] == "SUCCEEDED", result
    assert result["result"]["added"] == 2 and "data:image" not in str(result)
    after = state()
    assert len(after["jobs"]) == 2 and len(after["assets"]) == 4
    assert len({job["batch"] for job in after["jobs"]}) == 1
    for job in after["jobs"]:
        assert job["status"] == "ready" and job["payload"]["sync"] is False
        assert job["payload"]["copy"] == drafts[0]["text"] and job["payload"]["count"] == 1
    assert run(refs[:1])["status"] == "FAILED"
    assert run(refs[:1], after["revision"])["result"]["added"] == 0
    assert len(state()["jobs"]) == 2


def test_weibo_recheck_group_only_and_preserve_decisions(seeded_db, seeded_client, headers, operator_headers):
    """离线复检限定本人任务、异常分组、版本及保存开关，不入队。"""
    from app.core.money import to_money
    from app.domain.users import CustomRole
    from app.domain.weibo import (
        WeiboAsset, WeiboCapture, WeiboCommand, WeiboJob, WeiboProduct, WeiboSetting, WeiboStateRevision,
    )
    from app.workbench.weibo_publisher import reviews

    seeded_db.merge(CustomRole(code="OPERATOR", name="命令测试", permissions=["weibo.use"]))
    version = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    image = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
    label = "价格缺失或变动"
    task = WeiboCommand(user_id=1, action="collect", status="SUCCEEDED", payload={}, result={
        "reviewGroups": [{"label": label, "goods": ["870001", "870002", "870003", "870005"]}]})
    seeded_db.add_all([task, WeiboStateRevision(user_id=1, revision=version),
                       WeiboSetting(user_id=1, next_code="YYW001", collection_plan={
                           "enabled": False, "autoApprove": True, "pricing": {"mode": "fixed", "fixed": "15"}})])
    for goods in ["870001", "870002", "870003", "870004"]:
        payload = {"warehouse": True, "discounted": True, "cost": "100.00", "shelfStatus": "在售",
                   "count": 1, "total": 1, "filtered": 0, "facts": "王者荣耀 130英雄"}
        if goods == "870002":
            payload[reviews.KEY] = {"decision": "需修改", "code": "YYW001"}
        seeded_db.add_all([WeiboCapture(user_id=1, goods=goods, payload=payload),
                           WeiboAsset(user_id=1, storage_key="shots:" + goods, images=[image]),
                           WeiboProduct(goods=goods, cost=to_money("120" if goods == "870003" else "100"),
                                        capture={"shelfStatus": "在售"})])
    seeded_db.flush()
    body = {"revision": version, "task": task.id, "label": label, "autoApprove": True}
    seeded_db.commit()

    def execute(actor=headers, **changes):
        created = seeded_client.post(URL, headers=actor, json={"action": "recheck", "payload": {**body, **changes}})
        assert created.status_code == 200, created.text
        return seeded_client.get(URL, headers=actor, params={"command_id": created.json()["id"]}).json()["items"][0]

    try:
        assert seeded_client.post(URL, headers=headers, json={
            "action": "recheck", "payload": {**body, "goods": ["870004"]}}).status_code == 422
        assert execute(operator_headers)["status"] == "FAILED"
        assert execute(revision="bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb")["status"] == "FAILED"
        assert execute(refreshed=["870004"])["status"] == "FAILED"
        only_changed = execute(autoApprove=False, refreshed=["870003"])
        assert "检测合格 0 件" in only_changed["result"]["message"]
        dry = execute(autoApprove=False)
        assert "检测合格 1 件" in dry["result"]["message"], dry
        result = execute()
        assert result["status"] == "SUCCEEDED", result
        assert "自动通过 1 件" in result["result"]["message"] and "跳过 1 件" in result["result"]["message"]
        assert result["result"]["reviewGroups"] == [{"label": label, "goods": ["870003"]}]
        seeded_db.expire_all()
        saved = {row.goods: row.payload.get(reviews.KEY) for row in seeded_db.query(WeiboCapture).all()}
        assert saved["870001"]["price"] == "115.00" and saved["870001"]["decision"] == "已通过"
        assert saved["870002"]["decision"] == "需修改" and not saved["870003"] and not saved["870004"]
        assert seeded_db.query(WeiboJob).count() == 0
    finally:
        seeded_client.portal.call(browser.close, 1)


def test_weibo_missing_images_single_capture(seeded_client, headers):
    base = "/api/workbench/weibo/state"
    revision = seeded_client.get(base, headers=headers).json()["revision"]
    item = {"goods": "31460513", "cost": "605", "game": "王者荣耀"}
    first = seeded_client.post(base + "/chrome-page", headers=headers, json={"revision": revision, "items": [item]})
    assert first.status_code == 200
    payload = {"revision": first.json()["revision"], "missingGoods": item["goods"]}

    def check(**changes):
        return seeded_client.post(URL, headers=headers, json={"action": "recheck", "payload": {**payload, **changes}})

    assert check(autoApprove=True).status_code == 422
    assert check(missingGoods="999999").status_code >= 400
    assert check(revision=revision).status_code >= 400
    task = check().json()
    assert task["status"] == "SUCCEEDED"
    assert task["result"]["reviewGroups"] == [{"label": "配图不完整或不可用", "goods": [item["goods"]]}]
    assert check().json()["id"] == task["id"]
    saved = seeded_client.get(base, headers=headers).json()
    assert saved["revision"] == payload["revision"] and not saved["jobs"]
    assert not seeded_client.get(base + "/reviews", headers=headers).json()["items"]


def test_weibo_queue_registration_failure_rolls_back(seeded_db, monkeypatch):
    """后台任务注册失败后，同一时刻的采集仍能重试。"""
    from app.core.security import DEV_USERS
    from app.domain.weibo import WeiboCommand
    from app.workbench.weibo_publisher import commands

    def fail(*args):
        raise RuntimeError("注册失败")

    tasks = BackgroundTasks()
    monkeypatch.setattr(tasks, "add_task", fail)
    args = seeded_db, DEV_USERS["admin"], "collect", {"fresh": True}
    slot = "2026-12-20T09:00"
    with pytest.raises(RuntimeError, match="注册失败"):
        commands.submit(*args, tasks, scheduled_slot=slot)
    seeded_db.rollback()
    assert seeded_db.query(WeiboCommand).count() == 0
    retry = BackgroundTasks()
    commands.submit(*args, retry, scheduled_slot=slot)
    assert len(retry.tasks) == 1


@pytest.mark.parametrize("failure", [False, True])
def test_collection_does_not_replace_new_timer(monkeypatch, failure):
    """旧采集提交完成或失败均不能覆盖期间修改的新计划。"""
    import asyncio
    from app.workbench.weibo_publisher import schedule

    monkeypatch.setattr(schedule, "_timers", {})
    old = {"enabled": True, "times": ["09:00"]}
    new = {"enabled": True, "times": ["12:00"]}

    async def check():
        await schedule.update(1, old, 2)
        entered = asyncio.Event()
        resume = asyncio.Event()

        async def submit(*args):
            entered.set()
            await resume.wait()
            if failure:
                raise RuntimeError("提交失败")
            return BackgroundTasks()

        monkeypatch.setattr(asyncio, "to_thread", submit)
        pending = asyncio.create_task(schedule._collect(1, old, "slot", 2, schedule._timers[2, 1]))
        await entered.wait()
        await schedule.update(1, new, 2)
        timer = schedule._timers[2, 1]
        resume.set()
        await pending
        assert schedule._timers[2, 1] is timer and not timer.cancelled()

    asyncio.run(check())


def test_expired_queued_command_cannot_start(seeded_db, calls):
    """模拟中断后的迟到执行，已过期的排队任务不得启动。"""
    import asyncio
    from datetime import timedelta
    from app.core.security import DEV_USERS
    from app.domain.weibo import WeiboCommand
    from app.workbench.weibo_publisher import commands

    tasks = BackgroundTasks()
    created = commands.submit(seeded_db, DEV_USERS["admin"], "collect", {}, tasks)
    row = seeded_db.get(WeiboCommand, created.id)
    row.lease_until = commands.now_second() - timedelta(seconds=1)
    seeded_db.commit()
    asyncio.run(tasks())
    seeded_db.refresh(row)
    assert row.status == "FAILED" and row.attempt == 0 and row.lease_until is None
    assert not calls


def test_collection_restore_and_shutdown_release_timers(monkeypatch):
    """重启恢复同账号不同工作室计划，停用和关闭释放各自计时器。"""
    import asyncio
    from app.workbench.weibo_publisher import schedule

    plan = {"enabled": True, "times": ["09:00"]}
    monkeypatch.setattr(schedule, "_plans", lambda: [(1, plan, 2), (1, plan, 3)])
    monkeypatch.setattr(schedule, "_timers", {})
    monkeypatch.setattr(schedule, "_running", set())

    async def check():
        await schedule.restore()
        first, second = schedule._timers[2, 1], schedule._timers[3, 1]
        await schedule.update(1, None, 2)
        assert first.cancelled() and not second.cancelled()
        await schedule.shutdown()
        assert second.cancelled() and not schedule._timers and not schedule._running

    asyncio.run(check())
