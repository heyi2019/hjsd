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


@pytest.mark.parametrize("assigned", [True, False])
def test_same_account_and_goods_remain_independent_between_teams(seeded_client, seeded_db, headers, assigned):
    from app.domain.users import Team, User
    from app.shared.team_scope import reset_scope

    reset_scope(seeded_db)
    teams = [Team(code="weibo_team_a", name="铺货甲"), Team(code="weibo_team_b", name="铺货乙")]
    seeded_db.add_all(teams)
    seeded_db.flush()
    seeded_db.get(User, 1).team_ids = [team.id for team in teams] if assigned else []
    seeded_db.flush()
    scoped = [{**headers, "X-Team-Id": str(team.id)} for team in teams]
    products = "/api/workbench/weibo/products"
    revisions = []
    for auth, cost in zip(scoped, ("100", "200")):
        result = seeded_client.post(products + "/sync", headers=auth, json={"items": [
            {"goods": "00123", "capture": {"syncedAt": 1, "cost": cost}},
        ]})
        assert result.status_code == 200, result.text
        saved = seeded_client.put(URL, headers=auth, json=state(jobs=[job()]))
        assert saved.status_code == 200, saved.text
        revisions.append(saved.json()["revision"])
    assert revisions[0] != revisions[1]
    for auth, cost, revision in zip(scoped, ("100.00", "200.00"), revisions):
        assert seeded_client.get(products, headers=auth).json()["items"][0]["capture"]["cost"] == cost
        current = seeded_client.get(URL, headers=auth).json()
        assert current["revision"] == revision
        assert len(current["jobs"]) == 1 and current["jobs"][0]["id"] == job()["id"]


def test_personal_weibo_settings_cannot_reference_another_platform_account(seeded_db):
    from app.core.errors import PermissionDenied
    from app.core.security import CurrentUser
    from app.domain.users import Team, User
    from app.domain.weibo import WeiboSetting
    from app.shared.team_scope import bind_team, reset_scope

    reset_scope(seeded_db)
    team = Team(code="weibo_personal", name="个人设置工作室")
    other = User(username="other-platform", display_name="平台账号", role="CUSTOM_SUPER_ADMIN",
                 team_ids=[], password_hash="unused")
    seeded_db.add_all([team, other])
    seeded_db.flush()
    other_id = other.id
    actor = CurrentUser.build(id=1, username="admin", roles=["CUSTOM_SUPER_ADMIN"])
    bind_team(seeded_db, team.id, actor=actor)
    with pytest.raises(PermissionDenied, match="不属于当前工作室"):
        with seeded_db.begin_nested():
            seeded_db.add(WeiboSetting(user_id=other_id, created_by=actor.username))
            seeded_db.flush()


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
    stale = client.put(URL, headers=headers, json=state(revision="00000000-0000-0000-0000-000000000000"))
    assert stale.status_code == 409 and stale.json()["code"] == "VERSION_CONFLICT"
    assert client.get(URL, headers=headers).json() == out
    replaced = client.put(URL, headers=headers, json=state(revision=out["revision"], jobs=[]))
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["jobs"] == []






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


def test_weibo_review_private_restore_conflict_and_source_change(seeded_client, seeded_db, headers, operator_headers, viewer_headers):
    from app.domain.users import CustomRole
    seeded_db.merge(CustomRole(code="OPERATOR", name="微博审核测试", permissions=["weibo.use"]))
    seeded_db.flush()
    client = seeded_client
    url = URL + "/reviews"
    snapshot = state(captures=[{"goods": "00123", "syncedAt": 1000, "payload": {"cost": "100"}}],
                     assets=[{"storageKey": "shots:00123", "images": ["a", "b"]}])
    original = client.put(URL, headers=headers, json=snapshot).json()
    item = {"goods": "00123", "version": None, "price": "110.00", "code": "YYW001",
            "text": "¥110.00 ｜ YYW001 王者荣耀", "selected": [1], "current": True, "decision": "已通过"}
    batch = {"revision": original["revision"], "items": [item]}
    assert client.get(url, headers=viewer_headers).status_code == 403
    assert client.put(url, headers=viewer_headers, json=batch).status_code == 403
    saved = client.put(url, headers=headers, json=batch)
    assert saved.status_code == 200, saved.text
    version = saved.json()["version"]
    assert client.get(url, headers=operator_headers).json()["items"] == []
    assert client.put(url, headers=operator_headers, json=batch).status_code == 409
    assert client.put(url, headers=headers, json=batch).status_code == 409
    assert client.get(url, headers=headers).json()["items"] == [{**item, "version": version}]
    assert client.get(URL, headers=headers).json() == original
    item.update(version=version, selected=[2])
    assert client.put(url, headers=headers, json=batch).status_code == 422
    item.update(selected=[0], decision="需修改")
    assert client.put(url, headers=headers, json=batch).status_code == 200
    original["settings"]["interval"] = "180"
    original["captures"][0]["payload"]["_erpReview"] = {"decision": "已通过"}
    updated = client.put(URL, headers=headers, json=original).json()
    assert client.get(url, headers=headers).json()["items"][0]["decision"] == "需修改"
    assert client.put(url, headers=headers, json=batch).status_code == 409
    updated["assets"][0]["images"].reverse()
    assert client.put(URL, headers=headers, json=updated).status_code == 200
    assert client.get(url, headers=headers).json()["items"] == []


def test_weibo_scheduled_review_requires_opt_in_and_preserves_manual_decisions(seeded_db):
    from app.core.money import to_money
    from app.core.security import DEV_USERS
    from app.domain.weibo import WeiboAsset, WeiboCapture, WeiboJob, WeiboProduct, WeiboSetting, WeiboStateRevision
    from app.domain.weibo import WeiboCommand
    from app.workbench.weibo_publisher import commands, reviews, scheduled_review

    user = DEV_USERS["admin"]
    uid = user.id
    revision = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    seeded_db.add(WeiboStateRevision(user_id=uid, revision=revision))
    setting = WeiboSetting(user_id=uid, collection_plan={"enabled": True}, next_code="YYW001")
    seeded_db.add(setting)
    candidates = []
    for i in range(4):
        goods = str(700000 + i)
        payload = {"cost": "100.00", "shelfStatus": "在售", "warehouse": True, "discounted": True, "count": 1}
        if i == 0:
            payload[reviews.KEY] = {"code": "YYW001", "decision": "需修改", "current": True}
        seeded_db.add(WeiboCapture(user_id=uid, goods=goods, payload=payload))
        seeded_db.add(WeiboAsset(user_id=uid, storage_key="shots:" + goods, images=["stored"]))
        seeded_db.add(WeiboProduct(goods=goods, cost=to_money("120" if i == 1 else "100"),
                                    capture={"shelfStatus": "在售"}))
        candidates.append({"goods": goods, "count": 1, "price": "110.00",
                           "facts": "营地编号 123456" if i == 2 else "王者荣耀 130英雄"})
    seeded_db.flush()
    report = {"revision": revision, "items": candidates,
              "reasons": {"images": ["800001", "800002"], "price": ["800003"], "source": ["800004"]}}
    _, disabled = scheduled_review._save(seeded_db, user, report)
    assert disabled[-1] == {"label": "自动审核已关闭", "goods": [c["goods"] for c in candidates]}
    setting.collection_plan = {"enabled": True, "autoApprove": True}
    seeded_db.flush()
    _, stale = scheduled_review._save(seeded_db, user, {**report, "revision": "old"})
    assert stale[-1] == {"label": "采集数据已更新", "goods": [c["goods"] for c in candidates]}
    summary, groups = scheduled_review._save(seeded_db, user, report)
    assert "自动通过 1 件，待人工核对 6 件" in summary and "跳过 1 件" in summary
    assert groups == [
        {"label": "货源异常或非在售", "goods": ["800004"]},
        {"label": "价格缺失或变动", "goods": ["800003", "700001"]},
        {"label": "文案缺失或含内部信息", "goods": ["700002"]},
        {"label": "配图不完整或不可用", "goods": ["800001", "800002"]},
    ]
    assert "123456" not in summary and "700002" not in summary
    seeded_db.flush()
    seeded_db.add(WeiboCommand(user_id=uid, action="collect", status="SUCCEEDED", payload={},
                               result={"message": summary, "reviewGroups": groups, "images": ["private"]}))
    seeded_db.flush()
    assert commands.history(seeded_db, user, summary=True).items[0].result == {
        "message": summary, "reviewGroups": groups}
    repeated, _ = scheduled_review._save(seeded_db, user, report)
    assert "自动通过 0 件" in repeated and "跳过 2 件" in repeated
    saved = {item["code"]: item for item in reviews.load(seeded_db, user)["items"]}
    assert saved["YYW001"]["decision"] == "需修改"
    assert saved["YYW002"]["goods"] == "700003" and saved["YYW002"]["current"] is False
    assert len(saved) == 2 and seeded_db.query(WeiboJob).filter_by(user_id=uid).count() == 0


def test_weibo_summary_lazy_assets_and_settings(seeded_client, headers, viewer_headers):
    """首屏不带原图，按商品取图，设置保存保留历史内容并拒绝旧版本。"""
    client = seeded_client
    assets = [{"storageKey": "shots:" + key, "images": ["data:image/jpeg;base64,AAA"]} for key in ("00123", "00456")]
    saved = client.put(URL, headers=headers, json=state(jobs=[job()], assets=assets)).json()
    summary = client.get(URL + "/summary", headers=headers).json()
    assert summary["revision"] == saved["revision"]
    assert len(summary["assets"]) == 2 and all(a["deferred"] and a["images"] == [] for a in summary["assets"])
    query = {"revision": summary["revision"], "goods": ["00123"]}
    assert client.post(URL + "/assets", headers=headers, json=query).json() == assets[:1]
    body = {"revision": saved["revision"], "settings": {**saved["settings"], "daily": "12"}}
    assert client.put(URL + "/settings", headers=viewer_headers, json=body).status_code == 403
    updated = client.put(URL + "/settings", headers=headers, json=body)
    assert updated.status_code == 200 and updated.json()["revision"] != saved["revision"]
    assert client.put(URL + "/settings", headers=headers, json=body).status_code == 409
    assert client.post(URL + "/assets", headers=headers, json=query).status_code == 409
    full = client.get(URL, headers=headers).json()
    assert full["settings"]["daily"] == "12" and full["jobs"] == saved["jobs"]
    assert full["assets"] == saved["assets"]


@pytest.mark.parametrize("partial", [True, False])
def test_weibo_plan_registration_failure_preserves_revision(seeded_db, monkeypatch, partial):
    """计划注册失败时，局部设置和整份状态均保留原版本。"""
    from fastapi import BackgroundTasks
    from app.core.security import DEV_USERS
    from app.workbench.weibo_publisher import router, schemas, service

    user = DEV_USERS["admin"]
    original = service.save_state(seeded_db, user, schemas.StateIn.model_validate(state()))
    seeded_db.commit()
    body = state(original.revision)
    body["settings"]["collectionPlan"] = {"enabled": True}

    def fail(*args):
        raise RuntimeError("注册失败")

    tasks = BackgroundTasks()
    monkeypatch.setattr(tasks, "add_task", fail)
    with pytest.raises(RuntimeError, match="注册失败"):
        if partial:
            update = schemas.SettingsUpdate(revision=original.revision, settings=body["settings"])
            router.put_settings(update, seeded_db, tasks, user)
        else:
            router.put_state(schemas.StateIn.model_validate(body), seeded_db, tasks, user)
    seeded_db.rollback()
    assert service.load_state(seeded_db, user) == original
