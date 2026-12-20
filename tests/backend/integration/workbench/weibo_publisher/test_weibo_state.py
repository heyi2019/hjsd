"""WEIBO-13 工作台铺货状态后端化：整份快照一次提交、按账号隔离、乐观锁防并发覆盖。"""
from __future__ import annotations

import pytest

pytestmark = pytest.mark.integration
URL = "/api/workbench/weibo/state"


def state(revision=None, **overrides):
    body = {
        "revision": revision,
        "jobs": [], "archives": [], "captures": [], "assets": [],
        "settings": {"interval": "60", "daily": "10"},
    }
    body.update(overrides)
    return body


def job(code="YYW001", goods="00123", status="ready", batch="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"):
    return {"id": "11111111-1111-1111-1111-111111111111", "goods": goods, "code": code,
            "status": status, "batch": batch, "price": "110.00",
            "payload": {"copy": "文案", "url": "https://weibo.com/p/100808x"}}


def test_weibo_state_requires_permission(client, viewer_headers):
    assert client.get(URL).status_code == 401
    assert client.get(URL, headers=viewer_headers).status_code == 403
    assert client.put(URL, json=state()).status_code == 401
    denied = client.put(URL, headers=viewer_headers, json=state())
    assert denied.status_code == 403
    assert denied.json()["details"]["required"] == ["weibo.use"]


def test_weibo_state_round_trip_and_revision(seeded_client, seeded_db, headers):
    client = seeded_client
    empty = client.get(URL, headers=headers)
    assert empty.status_code == 200
    assert empty.json()["revision"] == "00000000-0000-0000-0000-000000000000"
    assert empty.json()["jobs"] == []

    first = state(jobs=[job()], archives=[{"goods": "00123", "code": "YYW001",
        "revision": "22222222-2222-2222-2222-222222222222", "count": 2, "payload": {"title": "标题"}}],
        captures=[{"goods": "00123", "syncedAt": 1000, "payload": {"cost": "100"}}],
        assets=[{"storageKey": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", "images": ["data:image/jpeg;base64,AAA"]}],
        settings={"interval": "90", "daily": "5", "topics": "超话", "nextCode": "YYW002"})
    saved = client.put(URL, headers=headers, json=first)
    assert saved.status_code == 200, saved.text
    out = saved.json()
    assert out["revision"] != "00000000-0000-0000-0000-000000000000"
    assert out["jobs"][0]["code"] == "YYW001"
    assert out["jobs"][0]["price"] == "110.00"
    assert out["jobs"][0]["payload"]["copy"] == "文案"
    assert out["archives"][0]["revision"] == "22222222-2222-2222-2222-222222222222"
    assert out["captures"][0]["syncedAt"] == 1000
    assert out["assets"][0]["images"] == ["data:image/jpeg;base64,AAA"]
    assert out["settings"]["interval"] == "90"
    assert out["settings"]["nextCode"] == "YYW002"

    reloaded = client.get(URL, headers=headers).json()
    assert reloaded == out


def test_weibo_state_optimistic_lock_rejects_stale(seeded_client, headers):
    client = seeded_client
    first = client.put(URL, headers=headers, json=state())
    assert first.status_code == 200
    stale_rev = "00000000-0000-0000-0000-000000000000"
    conflict = client.put(URL, headers=headers, json=state(revision=stale_rev))
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "VERSION_CONFLICT"
    # 冲突不改写已有状态。
    assert client.get(URL, headers=headers).json()["revision"] == first.json()["revision"]


def test_weibo_state_full_replace_removes_stale_rows(seeded_client, headers):
    client = seeded_client
    first = client.put(URL, headers=headers, json=state(jobs=[job()]))
    rev = first.json()["revision"]
    second = client.put(URL, headers=headers, json=state(revision=rev, jobs=[]))
    assert second.status_code == 200, second.text
    assert second.json()["jobs"] == []


def test_weibo_state_isolated_per_account(seeded_client, seeded_db, headers, operator_headers):
    from app.domain.users import CustomRole
    seeded_db.merge(CustomRole(code="OPERATOR", name="微博状态测试", permissions=["weibo.use"]))
    seeded_db.flush()
    client = seeded_client
    saved = client.put(URL, headers=headers, json=state(jobs=[job()]))
    assert saved.status_code == 200
    # 其他账号读到空状态，且能独立初始化自己的版本。
    other = client.get(URL, headers=operator_headers).json()
    assert other["jobs"] == []
    assert other["revision"] == "00000000-0000-0000-0000-000000000000"
    other_saved = client.put(URL, headers=operator_headers, json=state())
    assert other_saved.status_code == 200
    assert other_saved.json()["revision"] != saved.json()["revision"]
    # 管理员自己的状态未被另一个账号覆盖。
    assert client.get(URL, headers=headers).json()["jobs"][0]["code"] == "YYW001"


def test_weibo_state_rejects_invalid_payload_atomically(seeded_client, headers):
    client = seeded_client
    bad = state(jobs=[job()])
    bad["jobs"][0]["price"] = "-1"
    assert client.put(URL, headers=headers, json=bad).status_code == 422
    bad2 = state(jobs=[job(), job()])  # 重复 id
    assert client.put(URL, headers=headers, json=bad2).status_code == 422
    # 校验失败不写入任何数据。
    assert client.get(URL, headers=headers).json()["jobs"] == []
