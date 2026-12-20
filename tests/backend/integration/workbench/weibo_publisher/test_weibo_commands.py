"""WEIBO-13 铺货命令：ERP 提交动作，本机执行器领取/回报，租约防并发与崩溃恢复。"""
from __future__ import annotations

import pytest

pytestmark = pytest.mark.integration
URL = "/api/workbench/weibo/commands"


def test_weibo_commands_require_permission(client, viewer_headers):
    assert client.post(URL, json={"action": "collect"}).status_code == 401
    assert client.get(URL, headers=viewer_headers).status_code == 403
    assert client.post(URL + "/claim", headers=viewer_headers, json={}).status_code == 403


def test_weibo_command_claim_progress_finish(seeded_client, headers):
    client = seeded_client
    created = client.post(URL, headers=headers, json={"action": "collect", "payload": {"pages": 2}})
    assert created.status_code == 200, created.text
    cid = created.json()["id"]
    assert created.json()["status"] == "QUEUED"

    claim = client.post(URL + "/claim", headers=headers, json={})
    assert claim.status_code == 200
    assert claim.json()["command"]["id"] == cid
    lease = claim.json()["lease"]
    assert lease

    # 领取后再次领取为空（单执行器）。
    empty = client.post(URL + "/claim", headers=headers, json={})
    assert empty.json().get("command") is None

    prog = client.post(f"{URL}/{cid}/progress", headers={**headers, "X-Weibo-Lease": lease},
                       json={"progress": {"done": 1, "total": 2}})
    assert prog.status_code == 200
    assert prog.json()["progress"]["done"] == 1

    fin = client.post(f"{URL}/{cid}/finish", headers={**headers, "X-Weibo-Lease": lease},
                      json={"result": {"goods": ["00123"]}, "error": ""})
    assert fin.status_code == 200
    assert fin.json()["status"] == "SUCCEEDED"
    assert fin.json()["result"]["goods"] == ["00123"]


def test_weibo_command_no_duplicate_queued(seeded_client, headers):
    client = seeded_client
    body = {"action": "syncPrice", "payload": {"pages": 1}}
    first = client.post(URL, headers=headers, json=body)
    second = client.post(URL, headers=headers, json=body)
    assert first.json()["id"] == second.json()["id"]
    assert len(client.get(URL, headers=headers).json()["items"]) == 1


def test_weibo_command_lease_protection_and_cancel(seeded_client, headers):
    client = seeded_client
    created = client.post(URL, headers=headers, json={"action": "publish", "payload": {"id": "x"}})
    cid = created.json()["id"]
    client.post(URL + "/claim", headers=headers, json={})

    bad = client.post(f"{URL}/{cid}/finish", headers={**headers, "X-Weibo-Lease": "wrong"},
                      json={"result": {}, "error": ""})
    assert bad.status_code == 409
    assert bad.json()["code"] == "VERSION_CONFLICT"

    assert client.post(f"{URL}/{cid}/cancel", headers=headers).json()["status"] == "CANCELLED"


def test_weibo_command_isolated_per_account(seeded_client, seeded_db, headers, operator_headers):
    from app.domain.users import CustomRole
    seeded_db.merge(CustomRole(code="OPERATOR", name="命令测试", permissions=["weibo.use"]))
    seeded_db.flush()
    client = seeded_client
    client.post(URL, headers=headers, json={"action": "collect", "payload": {"pages": 1}})
    assert client.get(URL, headers=operator_headers).json()["items"] == []
    assert client.post(URL + "/claim", headers=operator_headers, json={}).json().get("command") is None


def test_weibo_login_otp_never_persisted(seeded_client, seeded_db, headers):
    """登录验证码不落库：库里脱敏、claim 时注入明文、finish 后清除。"""
    from app.domain.weibo import WeiboCommand

    client = seeded_client
    created = client.post(URL, headers=headers, json={
        "action": "loginMerchant", "payload": {"phone": "13800138000", "otp": "123456"},
    })
    assert created.status_code == 200, created.text
    cid = created.json()["id"]

    # 库里：手机号/验证码均为脱敏占位，绝不明文。
    row = seeded_db.get(WeiboCommand, cid)
    assert row.payload["phone"] == "***"
    assert row.payload["otp"] == "***"
    assert "13800138000" not in str(row.payload)
    assert "123456" not in str(row.payload)

    # claim：下发给执行器的 command 带明文（内存态注入）。
    claim = client.post(URL + "/claim", headers=headers, json={}).json()
    assert claim["command"]["id"] == cid
    assert claim["command"]["payload"]["otp"] == "123456"
    assert claim["command"]["payload"]["phone"] == "13800138000"
    lease = claim["lease"]

    # finish：清除内存态，再次 claim 无此命令。
    done = client.post(f"{URL}/{cid}/finish", headers={**headers, "X-Weibo-Lease": lease},
                       json={"result": {"loggedIn": True}, "error": ""})
    assert done.status_code == 200
    assert done.json()["status"] == "SUCCEEDED"
    assert client.post(URL + "/claim", headers=headers, json={}).json().get("command") is None
