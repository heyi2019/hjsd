"""线上 ERP 负责鉴权、派发与落库，微博助手在本机执行。"""
from concurrent.futures import ThreadPoolExecutor
import json

import pytest
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

from app.workbench.weibo_publisher import browser

pytestmark = pytest.mark.integration
URL = "/api/workbench/weibo/commands"


@pytest.fixture(autouse=True)
def remote(monkeypatch, tmp_path, seeded_db):
    monkeypatch.setenv("WEIBO_ASSISTANT_ONLY", "1")
    monkeypatch.setattr(browser, "_PROFILES", tmp_path)
    # 与 conftest 的外层测试事务隔离。助手拒绝写入时仅回滚这次保存。
    maker = sessionmaker(bind=seeded_db.get_bind(), join_transaction_mode="create_savepoint")
    monkeypatch.setattr("app.workbench.weibo_publisher.commands.Session", lambda bind: maker(bind=bind))
    monkeypatch.setattr("app.core.database.get_session_factory", lambda: maker)
    monkeypatch.setattr("app.workbench.weibo_publisher.schedule.get_session_factory", lambda: maker)


def test_weibo_assistant_offline_never_runs_on_server(seeded_client, headers, monkeypatch):
    calls = []

    async def forbidden(*args, **kwargs):
        calls.append(True)
        return {"ok": True, "result": {}}

    monkeypatch.setattr(browser, "run", forbidden)
    monkeypatch.setattr(browser, "session_for", forbidden)
    client = seeded_client
    client.post(URL, headers=headers, json={"action": "collect"}).raise_for_status()
    item = client.get(URL, headers=headers).json()["items"][0]
    assert item["status"] == "FAILED" and "微博助手" in item["error"]
    assert item["attempt"] == 0
    login = client.post(URL + "/login-view", headers=headers, json={
        "platform": "merchant", "window": "a"*32, "mode": "status"})
    assert "微博助手" in login.json()["error"]
    assert not calls


def test_weibo_assistant_rejects_web_origins_and_invalid_auth(seeded_client, admin_token_headers, headers):
    for extra in [headers, {"authorization": "Bearer invalid"}, {**admin_token_headers, "origin": "https://testserver"},
                  {**admin_token_headers, "x-team-id": "9999999"}]:
        with pytest.raises(WebSocketDisconnect), seeded_client.websocket_connect(URL + "/assistant", headers=extra):
            pytest.fail("禁止非助手或未授权连接")


def reply(ws, request, method, value):
    ws.send_bytes(json.dumps({"id": request["id"], "method": method, "value": value}).encode())
    ws.send_bytes(b"")


def test_weibo_assistant_dispatch_and_save(seeded_client, headers, admin_token_headers):
    client = seeded_client
    with client.websocket_connect(URL + "/assistant", headers=admin_token_headers) as ws, ThreadPoolExecutor(1) as pool:
        assert ws.receive_json()["ready"]
        with pytest.raises(WebSocketDisconnect), client.websocket_connect(URL + "/assistant", headers=admin_token_headers):
            pytest.fail("同一工作室同一账号只能连接一个助手")
        login = pool.submit(client.post, URL + "/login-view", headers=headers, json={
            "platform": "weibo", "mode": "status", "window": "a"*32})
        request = ws.receive_json()
        assert request["type"] == "login" and request["platform"] == "weibo"
        reply(ws, request, "done", {"loggedIn": True})
        assert login.result(timeout=5).json() == {"loggedIn": True}
        created = pool.submit(client.post, URL, headers=headers, json={"action": "collect", "payload": {"pages": 2}})
        request = ws.receive_json()
        assert request["command"]["payload"] == {"pages": 2}
        reply(ws, request, "progress", {"message": "读取中"})
        assert ws.receive_json()["type"] == "ack"
        state = request["state"]
        state["settings"]["collectionReport"] = "采集完成"
        reply(ws, request, "save", state)
        assert ws.receive_json()["value"] != state["revision"]
        reply(ws, request, "done", {"ok": True, "result": {"message": "已完成"}})
        created.result(timeout=5).raise_for_status()
        item = client.get(URL, headers=headers).json()["items"][0]
        assert item["status"] == "SUCCEEDED" and item["attempt"] == 1
        assert item["progress"]["message"] == "读取中"
        assert client.get("/api/workbench/weibo/state", headers=headers).json()["settings"]["collectionReport"] == "采集完成"


def test_weibo_assistant_real_local_browser_round_trip(seeded_client, admin_token_headers, headers, monkeypatch):
    """真实助手在临时 Chromium 中拼图、入队，未确认发布不得投递到助手。"""
    import asyncio
    from _repo import REPO_ROOT

    module = REPO_ROOT / "desktop/workbench/weibo_publisher"
    monkeypatch.syspath_prepend(str(module))
    import local_assistant

    client = seeded_client

    class Socket:
        async def send(self, data):
            ws.send_bytes(data)

        async def recv(self):
            return await asyncio.to_thread(ws.receive_text)

    async def execute(action, payload):
        request = pool.submit(client.post, URL, headers=headers, json={"action": action, "payload": payload})
        packet = await asyncio.to_thread(ws.receive_json)
        assert packet["command"]["action"] == action
        await local_assistant.process(Socket(), identity, packet)
        request.result(timeout=10).raise_for_status()
        row = client.get(URL, headers=headers).json()["items"][0]
        assert row["status"] == "SUCCEEDED", row
        return row["result"]

    async def scenario():
        try:
            source = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="
            image = (await execute("collage", {"items": [{"src": source}]}))["image"]
            assert image.startswith("data:image/jpeg;")
            draft = {"code": "YYW001", "goods": "12345678", "price": "123", "facts": "测试"}
            draft["copy"] = (await execute("generateCopy", draft))["copy"]
            await execute("enqueue", {"draft": draft, "images": [image],
                                      "urls": ["https://weibo.com/p/100808797f77be9d9061fef217bea864bf8586"]})
            state = client.get("/api/workbench/weibo/state", headers=headers).json()
            assert state["jobs"][0]["code"] == "YYW001"
            assert state["assets"][0]["images"] == [image]
            client.post(URL, headers=headers, json={"action": "publish", "payload": {"revision": state["revision"]}})
            assert client.get(URL, headers=headers).json()["items"][0]["status"] == "FAILED"
        finally:
            await browser.close(browser.scoped_key(identity["user"], identity["team"]))

    with client.websocket_connect(URL + "/assistant", headers=admin_token_headers) as ws, ThreadPoolExecutor(1) as pool:
        identity = ws.receive_json()
        asyncio.run(scenario())


def test_weibo_assistant_schedule_and_disconnect(seeded_client, headers, admin_token_headers):
    """同一时刻只向本机下发一次，断线不重投。"""
    import asyncio
    from app.workbench.weibo_publisher import schedule

    client = seeded_client
    plan = {"enabled": True, "times": ["11:20"], "pages": 2, "filters": {}}
    client.put("/api/workbench/weibo/state", headers=headers, json={"settings": {"collectionPlan": plan}}).raise_for_status()
    slot = "2026-12-28T11:20:00+08:00"

    def trigger():
        tasks = schedule._submit(identity["user"], plan, slot, identity["team"])
        assert tasks is not None
        asyncio.run(tasks())

    with ThreadPoolExecutor(1) as pool:
        with client.websocket_connect(URL + "/assistant", headers=admin_token_headers) as ws:
            identity = ws.receive_json()
            task = pool.submit(trigger)
            request = ws.receive_json()
            assert request["command"]["action"] == "collect"
            assert request["command"]["payload"]["_scheduledSlot"] == slot
            ws.close()
            task.result(timeout=8)
    trigger()
    items = client.get(URL, headers=headers).json()["items"]
    assert len(items) == 1 and items[0]["attempt"] == 1 and items[0]["status"] == "FAILED"


def test_weibo_assistant_cannot_change_schedule(seeded_client, headers, admin_token_headers):
    """只接收本次任务允许修改的部分，拒绝伪造的计划与跨任务回写。"""
    client = seeded_client
    with client.websocket_connect(URL + "/assistant", headers=admin_token_headers) as ws, ThreadPoolExecutor(1) as pool:
        assert ws.receive_json()["ready"]
        task = pool.submit(client.post, URL, headers=headers, json={"action": "collect"})
        request = ws.receive_json()
        state = request["state"]
        state["settings"]["collectionPlan"] = {"enabled": True, "times": ["05:00"]}
        reply(ws, request, "save", state)
        task.result(timeout=8).raise_for_status()
    item = client.get(URL, headers=headers).json()["items"][0]
    assert item["status"] == "FAILED"
    assert not client.get("/api/workbench/weibo/state", headers=headers).json()["settings"].get("collectionPlan")


def test_weibo_assistant_isolated_by_team(seeded_client, seeded_db, headers, admin_token_headers):
    from app.domain.users import Team
    from app.shared.team_scope import reset_scope

    reset_scope(seeded_db)
    a, b = Team(code="weibo_a", name="铺货甲"), Team(code="weibo_b", name="铺货乙")
    seeded_db.add_all([a, b])
    seeded_db.commit()
    client = seeded_client
    scope = {**headers, "X-Team-Id": str(b.id)}
    with client.websocket_connect(URL + "/assistant", headers={**admin_token_headers, "X-Team-Id": str(a.id)}) as ws:
        assert ws.receive_json()["team"] == a.id
        client.post(URL, headers=scope, json={"action": "collect"}).raise_for_status()
        row = client.get(URL, headers=scope).json()["items"][0]
        assert row["status"] == "FAILED" and row["attempt"] == 0
        assert client.get(URL, headers={**headers, "X-Team-Id": str(a.id)}).json()["items"] == []


def test_weibo_assistant_inventory_sync_is_limited_to_weibo(seeded_client, headers, admin_token_headers, seeded_db, monkeypatch):
    """采集快照和助手档案按商品编号合并。截图、文案、ERP 业务库存不参与。"""
    from _repo import REPO_ROOT
    from sqlalchemy import text

    monkeypatch.syspath_prepend(str(REPO_ROOT / "desktop/workbench/weibo_publisher"))
    client = seeded_client
    before = seeded_db.scalar(text("SELECT count(*) FROM stocks"))
    with client.websocket_connect(URL + "/assistant", headers=admin_token_headers) as ws, ThreadPoolExecutor(1) as pool:
        identity = ws.receive_json()
        created = pool.submit(client.post, URL, headers=headers, json={"action": "syncInventory"})
        packet = ws.receive_json()
        assert packet["command"]["action"] == "syncInventory" and packet["state"] == {}
        import local_inventory
        local_inventory.remember(browser._PROFILES, identity, {
            "captures": [{"goods": "12345", "syncedAt": 20, "payload": {
                "game": "王者荣耀", "warehouse": True, "discounted": True, "cost": "180",
                "shelfStatus": "在售", "facts": "私人文案", "title": "内部标题"}}],
            "archives": [{"goods": "12345", "code": "YYW004", "payload": {
                "updatedAt": 15, "price": "240", "platform": "微博", "copy": "私人文案"}}],
            "assets": [{"storageKey": "shots:12345", "images": ["私人图片"]}],
        })
        items = local_inventory.read(browser._PROFILES, identity)
        assert len(items) == 1 and "私人" not in str(items) and "内部标题" not in str(items)
        assert not local_inventory.read(browser._PROFILES, {**identity, "user": 44})
        assert not local_inventory.read(browser._PROFILES, {**identity, "team": 88})
        reply(ws, packet, "done", {"ok": True, "inventory": items})
        created.result(timeout=10).raise_for_status()
        shared = client.get("/api/workbench/weibo/products", headers=headers).json()["items"]
        assert len(shared) == 1 and shared[0]["goods"] == "12345"
        assert shared[0]["capture"]["cost"] == "180.00" and shared[0]["capture"]["shelfStatus"] == "在售"
        assert shared[0]["product"]["code"] == "YYW004" and shared[0]["product"]["price"] == "240.00"
        assert seeded_db.scalar(text("SELECT count(*) FROM stocks")) == before
        row = client.get(URL, headers=headers).json()["items"][0]
        assert row["status"] == "SUCCEEDED" and row["result"]["synced"] == 1
        assert "inventory" not in row["result"]
