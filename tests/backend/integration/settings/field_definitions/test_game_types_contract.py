"""MASTER-01 游戏类型标准主数据：Service 与 HTTP 契约测试。

补齐 `app/field_definitions/game_types.py`（原 app/foundation/game_types.py，
64%→100%）与对应 router 中 game-types 一整段未被 HTTP 层覆盖的端点。既有 `test_game_types.py` 只调 service，
本文件补两端点契约 + service 的更新/停用/默认值/404 分支。
"""
from __future__ import annotations

import pytest

from app.core.errors import NotFound, Validation
from app.settings.field_definitions.game_types import (
    create_game_type,
    list_game_types,
    set_game_type_active,
    set_game_type_default,
    update_game_type,
)


def test_game_type_delete_participates_in_caller_transaction(seeded_db):
    from types import SimpleNamespace
    from sqlalchemy import event, select
    from app.domain.foundation import AuditLog, GameTypeOption
    from app.domain.options import OptionSet
    from app.shared.games.game_references import GAME_REFERENCE_ARCHIVE
    from app.settings.field_definitions.routers.game_types_router import delete_game_type

    item = create_game_type(seeded_db, name="事务删除测试", actor="pytest")
    item_id = item.id
    seeded_db.commit()
    archive = seeded_db.scalar(select(OptionSet).where(OptionSet.code == GAME_REFERENCE_ARCHIVE))
    original_options = [dict(entry) for entry in archive.options] if archive else None
    commits = []
    def after_commit(_session):
        commits.append(True)
    event.listen(seeded_db, "after_commit", after_commit)
    try:
        delete_game_type(item_id, seeded_db, SimpleNamespace(username="admin"))
        assert commits == []
        seeded_db.rollback()
        assert seeded_db.get(GameTypeOption, item_id) is not None
        archive = seeded_db.scalar(select(OptionSet).where(OptionSet.code == GAME_REFERENCE_ARCHIVE))
        assert ([dict(entry) for entry in archive.options] if archive else None) == original_options
        assert seeded_db.scalar(select(AuditLog).where(
            AuditLog.entity_type == "GameTypeOption", AuditLog.entity_id == str(item_id),
            AuditLog.action == "GAME_TYPE_DELETE",
        )) is None
    finally:
        event.remove(seeded_db, "after_commit", after_commit)


class TestGameTypeService:
    def test_negative_sort_order_is_rejected_before_database_write(self, seeded_db):
        with pytest.raises(Validation, match="排序值不能为负数"):
            create_game_type(seeded_db, name="无效排序", actor="pytest", sort_order=-1)

        item = create_game_type(seeded_db, name="有效排序", actor="pytest")
        original_order = item.sort_order
        with pytest.raises(Validation, match="排序值不能为负数"):
            update_game_type(seeded_db, item.id, expected={"name": item.name, "sort_order": item.sort_order, "channel_regions": item.channel_regions}, actor="pytest", sort_order=-1)
        assert item.sort_order == original_order

    def test_list_excludes_inactive_when_requested(self, seeded_db):
        created = create_game_type(seeded_db, name="临时停用类型", actor="pytest")
        seeded_db.commit()
        set_game_type_active(seeded_db, created.id, False, actor="pytest")
        seeded_db.commit()
        all_items = list_game_types(seeded_db)
        active_only = list_game_types(seeded_db, include_inactive=False)
        assert created.id in [it.id for it in all_items]
        assert created.id not in [it.id for it in active_only]
        assert all(item.is_active for item in active_only)

    def test_update_missing_game_type_raises(self, seeded_db):
        with pytest.raises(NotFound):
            update_game_type(seeded_db, 999999, expected={}, actor="pytest", name="不存在")

    def test_update_game_type_applies_fields(self, seeded_db):
        created = create_game_type(seeded_db, name="测试类型A", actor="pytest")
        seeded_db.commit()
        updated = update_game_type(
            seeded_db, created.id, expected={"name": created.name, "sort_order": created.sort_order, "channel_regions": created.channel_regions}, actor="pytest", name="测试类型A改", sort_order=7
        )
        assert updated.name == "测试类型A改"
        assert updated.sort_order == 7

    def test_update_game_type_rejects_duplicate_name(self, seeded_db):
        created = create_game_type(seeded_db, name="重名类型", actor="pytest")
        seeded_db.commit()
        with pytest.raises(Validation, match="游戏类型已存在"):
            update_game_type(seeded_db, created.id, expected={"name": created.name, "sort_order": created.sort_order, "channel_regions": created.channel_regions}, actor="pytest", name="王者荣耀")

    def test_set_game_type_active_success(self, seeded_db):
        created = create_game_type(seeded_db, name="测试类型B", actor="pytest")
        seeded_db.commit()
        updated = set_game_type_active(seeded_db, created.id, False, actor="pytest")
        assert updated.is_active is False

    def test_cannot_set_inactive_as_default(self, seeded_db):
        created = create_game_type(seeded_db, name="测试类型C", actor="pytest")
        seeded_db.commit()
        set_game_type_active(seeded_db, created.id, False, actor="pytest")
        seeded_db.commit()
        with pytest.raises(Validation, match="停用的游戏类型不能设为默认"):
            set_game_type_default(seeded_db, created.id, True, actor="pytest")


class TestGameTypeApi:
    def test_stale_edit_cannot_remove_another_users_channel(self, seeded_client, headers):
        created = seeded_client.post("/api/game-types", json={"name": "并发游戏", "channel_regions": [{"label": "原渠道"}]}, headers=headers).json()
        snapshot = {key: created[key] for key in ("name", "sort_order", "channel_regions")}
        missing = seeded_client.patch(f"/api/game-types/{created['id']}", json={"name": "没有快照"}, headers=headers)
        assert missing.status_code == 422
        first = seeded_client.patch(f"/api/game-types/{created['id']}", json={"expected": snapshot, "channel_regions": [*snapshot["channel_regions"], {"label": "新渠道"}]}, headers=headers)
        assert first.status_code == 200, first.text
        stale = seeded_client.patch(f"/api/game-types/{created['id']}", json={"expected": snapshot, "name": "旧表单名称", "channel_regions": snapshot["channel_regions"]}, headers=headers)
        assert stale.status_code == 409
        assert stale.json()["code"] == "VERSION_CONFLICT"
        current = next(item for item in seeded_client.get("/api/game-types", headers=headers).json() if item["id"] == created["id"])
        assert [item["label"] for item in current["channel_regions"]] == ["原渠道", "新渠道"]
        assert current["name"] == "并发游戏"

    def test_game_and_channel_codes_stay_stable_when_labels_change(self, seeded_client, headers):
        created = seeded_client.post(
            "/api/game-types",
            json={"name": "新游戏", "channel_regions": [{"label": "安卓区"}]},
            headers=headers,
        )
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["value"] == f"game_{body['id']:02d}"
        assert body["channel_regions"] == [{"value": "channel_01", "label": "安卓区"}]

        edited = seeded_client.patch(
            f"/api/game-types/{body['id']}",
            json={"expected": {key: body[key] for key in ("name", "sort_order", "channel_regions")}, "name": "新游戏改名", "channel_regions": [{"value": "channel_01", "label": "安卓新版"}]},
            headers=headers,
        )
        assert edited.status_code == 200, edited.text
        assert edited.json()["value"] == body["value"]
        assert edited.json()["channel_regions"] == [{"value": "channel_01", "label": "安卓新版"}]

        added = seeded_client.patch(
            f"/api/game-types/{body['id']}",
            json={"expected": {key: edited.json()[key] for key in ("name", "sort_order", "channel_regions")}, "channel_regions": [{"label": "iOS"}]}, headers=headers,
        )
        assert added.status_code == 200, added.text
        assert added.json()["channel_regions"] == [{"value": "channel_02", "label": "iOS"}]

    @staticmethod
    def _non_default_id(client, headers: dict) -> int:
        resp = client.get("/api/game-types", headers=headers)
        assert resp.status_code == 200, resp.text
        target = next(it for it in resp.json() if not it["is_default"])
        return target["id"]

    @staticmethod
    def _first_id(client, headers: dict) -> int:
        resp = client.get("/api/game-types", headers=headers)
        assert resp.status_code == 200, resp.text
        return resp.json()[0]["id"]

    def test_list_game_types_endpoint(self, seeded_client, headers):
        resp = seeded_client.get(
            "/api/game-types", params={"include_inactive": "false"}, headers=headers
        )
        assert resp.status_code == 200, resp.text
        assert all(item["is_active"] for item in resp.json())

    def test_create_game_type_endpoint(self, seeded_client, headers):
        resp = seeded_client.post(
            "/api/game-types",
            json={"name": "接口新增类型", "sort_order": 3, "is_default": False},
            headers=headers,
        )
        assert resp.status_code == 201, resp.text
        assert resp.json()["name"] == "接口新增类型"

    def test_update_game_type_endpoint(self, seeded_client, headers):
        current = seeded_client.get("/api/game-types", headers=headers).json()[0]
        gid = current["id"]
        resp = seeded_client.patch(
            f"/api/game-types/{gid}",
            json={"expected": {key: current[key] for key in ("name", "sort_order", "channel_regions")}, "name": "接口改名", "sort_order": 11},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["name"] == "接口改名"

    def test_set_game_type_active_endpoint(self, seeded_client, headers):
        gid = self._non_default_id(seeded_client, headers)
        resp = seeded_client.patch(
            f"/api/game-types/{gid}/active",
            params={"active": "false"},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_active"] is False

    def test_set_game_type_default_endpoint(self, seeded_client, headers):
        gid = self._first_id(seeded_client, headers)
        resp = seeded_client.patch(
            f"/api/game-types/{gid}/default",
            params={"is_default": "true"},
            headers=headers,
        )
        assert resp.status_code == 200, resp.text
        assert resp.json()["is_default"] is True

    def test_delete_game_type_endpoint(self, seeded_client, headers):
        gid = self._non_default_id(seeded_client, headers)
        resp = seeded_client.delete(f"/api/game-types/{gid}", headers=headers)
        assert resp.status_code == 204, resp.text

        remaining = seeded_client.get(
            "/api/game-types", params={"include_inactive": "true"}, headers=headers
        )
        assert remaining.status_code == 200, remaining.text
        assert gid not in {item["id"] for item in remaining.json()}

    def test_game_type_404_returns_not_found(self, seeded_client, headers):
        resp = seeded_client.patch(
            "/api/game-types/999999/active",
            params={"active": "false"},
            headers=headers,
        )
        assert resp.status_code == 404, resp.text


def test_reorder_game_types_rejects_stale_order(seeded_client, seeded_db, headers):
    from app.settings.field_definitions.game_types import create_game_type
    create_game_type(seeded_db, name="排序游戏甲", actor="pytest")
    create_game_type(seeded_db, name="排序游戏乙", actor="pytest")
    original = [row["id"] for row in seeded_client.get("/api/game-types", headers=headers).json()]
    reordered = [*original[:-2], original[-1], original[-2]]
    result = seeded_client.put("/api/game-types/order", json={"ids": reordered, "expected_ids": original}, headers=headers)
    assert result.status_code == 200, result.text
    assert [row["id"] for row in seeded_client.get("/api/game-types", headers=headers).json()] == reordered
    stale = seeded_client.put("/api/game-types/order", json={"ids": original, "expected_ids": original}, headers=headers)
    assert stale.status_code == 409


def test_catalog_learning_publishes_once_without_overwriting_managed_data(
    seeded_client, seeded_db, headers, operator_headers, viewer_headers,
):
    from sqlalchemy import select

    from app.domain.foundation import AuditLog
    from app.shared.games.game_terms import catalog_terms

    game, other = list_game_types(seeded_db)
    path = f"/api/game-types/{game.id}/catalog"
    hero = seeded_client.post(path, headers=headers, json={
        "kind": "hero", "name": "李白", "aliases": ["太白"], "value_grade": "S", "rarity": "限定",
    }).json()
    assert seeded_client.get(path, headers=operator_headers).status_code == 403
    assert seeded_client.get(path + "/heroes", headers=viewer_headers).status_code == 403
    assert seeded_client.get(path + "/heroes", headers=operator_headers).json() == [{"id": hero["id"], "name": "李白"}]
    data = {
        "source": "finder", "request_id": "confirmed-1",
        "entries": [
            {"kind": "hero", "name": " 李白 ", "aliases": ["诗仙", "太白"]},
            {"kind": "hero", "name": "李白", "aliases": ["诗仙", "白哥"]},
            {"kind": "skin", "name": "凤求凰", "hero_id": hero["id"], "aliases": ["凤凰"]},
            {"kind": "item", "name": "水晶"},
            {"kind": "term", "name": "全皮肤", "aliases": ["满皮"]},
        ],
    }
    for source in ("ai", "manual", "artwork", "description"):
        denied = seeded_client.post(path + "/learn", headers=operator_headers, json={**data, "source": source})
        assert denied.status_code == 403
    assert seeded_client.post(path + "/learn", headers=viewer_headers, json=data).status_code == 403
    result = seeded_client.post(path + "/learn", headers=operator_headers, json=data)
    assert result.status_code == 200, result.text
    assert result.json() == {"created": 3, "updated": 1, "unchanged": 0}
    assert seeded_client.post(path + "/learn", headers=operator_headers, json=data).json() == result.json()
    assert seeded_client.post(path + "/learn", headers=operator_headers,
                              json={**data, "entries": data["entries"][:1]}).status_code == 409
    assert seeded_client.post(path + "/learn", headers=operator_headers, json={
        **data, "request_id": "confirmed-2", "source": "acquisition",
    }).json() == {"created": 0, "updated": 0, "unchanged": 4}
    rows = seeded_client.get(path, headers=headers).json()
    assert len(rows) == 4
    assert rows[0] == {**hero, "aliases": ["太白", "诗仙", "白哥"], "revision": 2}
    terms = {item["alias"]: item["canonical"] for item in catalog_terms(seeded_db, game.id)}
    assert terms["满皮"] == "全皮肤" and terms["凤凰"] == "凤求凰" and terms["太白"] == "李白"
    assert not catalog_terms(seeded_db, other.id)
    audits = seeded_db.scalars(select(AuditLog).where(
        AuditLog.actor == "operator", AuditLog.action == "GAME_CATALOG_LEARN"
    ).order_by(AuditLog.id)).all()
    assert [item.after_json["source"] for item in audits] == ["finder", "acquisition"]
    assert set(audits[0].after_json["entries"]) == {item["id"] for item in rows}


def test_catalog_learning_blocks_cross_game_disabled_and_ambiguous_words(seeded_client, seeded_db, headers):
    game, other = list_game_types(seeded_db)
    path = f"/api/game-types/{game.id}/catalog"
    other_path = f"/api/game-types/{other.id}/catalog"

    def submit(*entries, where=path):
        return seeded_client.post(where + "/learn", headers=headers,
                                  json={"request_id": "one", "source": "ai", "entries": list(entries)})

    hero = {"kind": "hero", "name": "孙尚香"}
    a = seeded_client.post(path, headers=headers, json=hero).json()["id"]
    b = seeded_client.post(path, headers=headers, json={"kind": "hero", "name": "吕布"}).json()["id"]
    inactive = {"kind": "hero", "name": "赵云"}
    c = seeded_client.post(path, headers=headers, json={**inactive, "is_active": False}).json()["id"]
    disabled = {"kind": "term", "name": "满皮"}
    seeded_client.post(path, headers=headers, json={**disabled, "is_active": False})
    assert [r["id"] for r in seeded_client.get(path + "/heroes", headers=headers).json()] == [a, b]
    skin = {"kind": "skin", "name": "末日机甲", "hero_id": a}
    item = {"kind": "item", "name": "水晶"}
    assert submit(skin, where=other_path).status_code == 422
    assert submit(item, {**skin, "hero_id": c}).status_code == 422
    assert submit(item, inactive).status_code == 422
    assert submit(item, disabled).status_code == 422
    assert submit({**item, "is_active": True}).status_code == 422
    assert submit({**hero, "aliases": ["吕布"]}).status_code == 409
    assert submit(item, {**hero, "aliases": ["水晶"]}).status_code == 409
    assert len(seeded_client.get(path, headers=headers).json()) == 4
    assert submit(skin, {**skin, "hero_id": b}).json() == {"created": 2, "updated": 0, "unchanged": 0}
    set_game_type_active(seeded_db, other.id, False, actor="pytest")
    assert submit(item, where=other_path).status_code == 422
    assert seeded_client.get(other_path + "/heroes", headers=headers).status_code == 422


def test_catalog_learning_rolls_back_partial_writes_and_allows_same_key_retry(seeded_db, monkeypatch):
    from sqlalchemy import select
    from app.core.security import CurrentUser, PERM_ARTWORK_USE
    from app.domain.foundation import AuditLog
    from app.settings.field_definitions import catalog_learning
    from app.settings.field_definitions.game_catalog import list_entries

    game = list_game_types(seeded_db)[0]
    user = CurrentUser(id=2, username="art", permissions=frozenset((PERM_ARTWORK_USE,)))
    request = catalog_learning.LearnRequest.model_validate({
        "source": "artwork", "request_id": "confirmed-batch",
        "entries": [{"kind": "term", "name": "满皮"}, {"kind": "item", "name": "水晶"}],
    })
    real_save = catalog_learning.save_entry

    def interrupt(db, game_id, draft, actor):
        if draft.kind == "item":
            raise Validation("第二条失败")
        return real_save(db, game_id, draft, actor)

    with monkeypatch.context() as patch:
        patch.setattr(catalog_learning, "save_entry", interrupt)
        with pytest.raises(Validation, match="第二条失败"):
            catalog_learning.learn(seeded_db, game.id, request, user)
    assert not list_entries(seeded_db, game.id)
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.actor == user.username)) is None
    assert catalog_learning.learn(seeded_db, game.id, request, user).created == 2
    request = request.model_copy(update={"source": "description", "request_id": "description-read"})
    assert catalog_learning.learn(seeded_db, game.id, request, user).unchanged == 2


def test_catalog_import_resolves_heroes_and_rolls_back(seeded_client, seeded_db, headers, viewer_headers):
    from app.settings.field_definitions.game_types import list_game_types
    game = list_game_types(seeded_db)[0]
    base = f"/api/game-types/{game.id}/catalog"
    hero = dict(game=game.name, name="李白", kind="hero", aliases=["太白"])
    skin = dict(game=game.name, name="凤求凰", kind="skin", hero="李白", rarity="限定")
    def send(items, auth=headers):
        return seeded_client.post(base + "/import", headers=auth, json={"items": items})
    assert send([hero], viewer_headers).status_code == 403
    assert send([hero, dict(skin, hero="错误")]).status_code == 422
    assert seeded_client.get(base, headers=headers).json() == []
    assert send([skin, hero]).json() == {"created": 2, "skipped": 0}
    assert send([hero, skin]).json()["skipped"] == 2
    owner, child = seeded_client.get(base, headers=headers).json()
    assert child["hero_id"] == owner["id"] and child["rarity"] == "限定"
