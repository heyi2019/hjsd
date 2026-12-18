"""铺货命令：ERP 提交动作，本机执行器领取/回报，租约防并发与崩溃恢复。"""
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
