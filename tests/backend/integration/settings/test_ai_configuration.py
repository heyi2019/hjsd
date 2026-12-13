"""MASTER-01 选项字典 / AI 接口配置的访问与密钥保护。

db 标记由 client/db 夹具经 v1_engine 自动派生，不手工声明。
"""

from unittest.mock import patch
from urllib.error import HTTPError, URLError


def test_wechat_settings_do_not_break_public_option_list(client, headers, db):
    from fastapi.testclient import TestClient
    from app.domain.options import OptionSet
    recognition = client.put('/api/wechat/recognition-settings', headers=headers,
        json={'voice_enabled':True, 'image_enabled':False, 'expected':{'voice_enabled':False, 'image_enabled':False}})
    batch = client.put('/api/wechat/analysis-settings', headers=headers,
        json={'auto_enabled':True, 'expected_auto_enabled':False})
    assert recognition.status_code == 200 and batch.status_code == 200
    db.add(OptionSet(code='WECHAT_LEAD_RULES', label='规则', group='SYSTEM', editable=False,
                     options=[{'keywords':['预算']}], created_by='pytest', updated_by='pytest'))
    db.flush()
    with TestClient(client.app, raise_server_exceptions=False) as tolerant:
        result = tolerant.get('/api/option-sets', headers=headers)
    assert result.status_code == 200, result.text
    codes = {row['code'] for row in result.json()['items']}
    assert 'WECHAT_RECOGNITION_SETTINGS' not in codes
    assert 'WECHAT_BATCH_ANALYSIS_SETTINGS' not in codes
    assert 'WECHAT_LEAD_RULES' not in codes


def test_wechat_internal_option_codes_cannot_be_created_or_accessed_generically(client, headers):
    codes = ['AI_MODEL_SELECTION', 'WECHAT_RECOGNITION_SETTINGS', 'WECHAT_BATCH_ANALYSIS_SETTINGS', 'WECHAT_LEAD_RULES']
    for code in codes:
        create = client.post('/api/option-sets', headers=headers, json={'code':code, 'label':'抢占内部配置'})
        assert create.status_code == 422
        assert client.get(f'/api/option-sets/{code}', headers=headers).status_code == 404
    recognition = client.put('/api/wechat/recognition-settings', headers=headers,
        json={'voice_enabled':True, 'image_enabled':False, 'expected':{'voice_enabled':False, 'image_enabled':False}})
    batch = client.put('/api/wechat/analysis-settings', headers=headers,
        json={'auto_enabled':True, 'expected_auto_enabled':False})
    assert recognition.status_code == 200 and batch.status_code == 200
    for code in codes:
        assert client.get(f'/api/option-sets/{code}', headers=headers).status_code == 404
        assert client.put(f'/api/option-sets/{code}', headers=headers, json={'label':'篡改'}).status_code == 422
        assert client.post(f'/api/option-sets/{code}/items', headers=headers, json={'label':'篡改'}).status_code == 422
        assert client.delete(f'/api/option-sets/{code}', headers=headers).status_code == 422
    assert client.get('/api/wechat/recognition-settings', headers=headers).json() == {'voice_enabled':True, 'image_enabled':False}
    assert client.get('/api/wechat/analysis-settings', headers=headers).json() == {'auto_enabled':True, 'registration_mode':'OFF'}


def test_ai_finder_detail_url_matches_site_native_route():
    """深链必须走站点原生 `#/game/detail`，path 不带账号段，否则被重定向到列表页。"""
    from app.workbench.ai_finder.service import _detail_url

    url = _detail_url("https://yxjyzh.com/#/game/nnOv?id=1", 27057428, "nnOv")
    assert url == "https://yxjyzh.com/#/game/detail?goods_id=27057428&account_id=nnOv"
    assert "/game/nnOv/" not in url


def test_ai_finder_detail_title_uses_area_and_server():
    """详情接口无 game_nickname 字段；账号名取 area+server，与站点详情页一致。"""
    from app.workbench.ai_finder import service

    raw = {
        "id": 27057428, "area": "安卓QQ", "server": "默认服", "game_title": "王者荣耀",
        "price": "1888", "status_desc": "已上架", "sub_title": "实名: 不可修改",
    }
    with patch("app.workbench.ai_finder.client.call_api", return_value={"data": raw}):
        detail = service.get_detail(27057428, "https://yxjyzh.com/#/game/nnOv?id=1")
    assert detail.title == "安卓QQ 默认服"
    assert detail.collections == []
    raw["propertyDetail"] = {
        "basePropertyPairs": [{"name": "英雄数", "value": "127"}, {"name": "典藏皮肤数", "value": "2"}],
        "propertiesInfo": {"fps": [
            {"title": "英雄", "countType": "ALL", "hasNum": 125, "total": 134},
            {"title": "皮肤", "countType": "ALL", "hasNum": "972", "total": "972"},
            {"title": "小兵皮肤", "countType": "ALL", "hasNum": 2, "total": 13},
        ]},
    }
    with patch.object(service.client, "call_api", return_value={"data": raw}):
        hero, skin = service.get_detail(raw["id"], "").collections
        assert (hero.name, hero.owned, hero.total, hero.complete) == ("英雄", 125, 134, None)
        assert skin.name == "皮肤" and skin.complete is True
        raw["propertyDetail"]["basePropertyPairs"][0]["value"] = "125"
        assert service.get_detail(raw["id"], "").collections[0].complete is False
        raw["sub_title"] = "英雄数: 131 典藏皮肤数: 2"
        hero, skin = service.get_detail(raw["id"], "").collections
        assert hero.complete is None and skin.complete is True
        raw["propertyDetail"]["propertiesInfo"]["fps"][0]["total"] = 0
        assert [row.name for row in service.get_detail(raw["id"], "").collections] == ["皮肤"]


def test_ai_search_website_configuration(client, headers, viewer_headers, db):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.workbench.ai_finder.schemas import FinderFilters

    url = "/api/ai-search-configuration"
    assert client.get(url, headers=viewer_headers).status_code == 403
    assert client.get(url, headers=headers).json()["website_url"] == ""
    value = "https://yxjyzh.com/#/game/nnOv?id=1"
    assert client.put(url, headers=viewer_headers, json={"website_url": value}).status_code == 403
    saved = client.put(url, headers=headers, json={"website_url": value})
    assert saved.status_code == 200 and saved.json()["website_url"] == value
    assert client.get(url, headers=headers).json()["website_url"] == value
    with patch("app.workbench.ai_finder.service.search", return_value=(FinderFilters(), [], 0, 0, True, None)) as search:
        assert client.post("/api/ai-finder/search", headers=headers, json={"requirement": "王者"}).status_code == 200
        assert search.call_args.args[2] == value
    assert db.scalar(select(AuditLog).where(AuditLog.entity_id == "AI_SEARCH_WEBSITE", AuditLog.entity_type == "ai_search_configuration"))
    assert client.put(url, headers=headers, json={"website_url": "javascript:alert(1)"}).status_code == 422
    assert client.put(url, headers=headers, json={"website_url": "https://user:pass@example.com/"}).status_code == 422
    assert client.get("/api/option-sets/AI_SEARCH_WEBSITE", headers=headers).status_code == 404
    assert client.delete("/api/option-sets/AI_SEARCH_WEBSITE", headers=headers).status_code == 422
    assert client.put(url, headers=headers, json={"website_url": ""}).json()["website_url"] == ""

def test_ai_configuration_requires_permission_and_never_returns_key(client, headers, viewer_headers, db):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.domain.options import OptionSet
    from app.settings.ai_configuration import CODE, cipher
    url = "/api/ai-configuration"
    assert client.get(url, headers=viewer_headers).status_code == 403
    assert client.put(url, headers=viewer_headers, json={"api_key": "sk-test-secret"}).status_code == 403
    initial = client.get(url, headers=headers)
    assert initial.status_code == 200
    assert initial.json()["has_api_key"] is False
    assert initial.json()["model"] == "deepseek-flash"
    saved = client.put(url, headers=headers, json={"api_key": "sk-test-secret"})
    assert saved.status_code == 200, saved.text
    assert saved.json()["has_api_key"] is True
    assert "sk-test-secret" not in saved.text
    assert "sk-test-secret" not in client.get(url, headers=headers).text
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    assert row.description != "sk-test-secret"
    assert cipher().decrypt(row.description.encode()).decode() == "sk-test-secret"
    assert client.get(f"/api/option-sets/{CODE}", headers=headers).status_code == 404
    assert CODE not in client.get("/api/option-sets", headers=headers).text
    assert client.delete(f"/api/option-sets/{CODE}", headers=headers).status_code == 422
    audit = db.scalars(select(AuditLog).where(AuditLog.entity_id == CODE)).all()
    assert audit and "sk-test-secret" not in repr([(entry.before_json, entry.after_json) for entry in audit])


def test_ai_configuration_model_can_change_without_reentering_saved_key(client, headers, db):
    from sqlalchemy import select
    from app.domain.options import OptionSet
    from app.settings.ai_configuration import CODE, cipher
    url = "/api/ai-configuration"
    assert client.put(url, headers=headers, json={"model": "deepseek-flash"}).status_code == 422
    assert client.put(url, headers=headers, json={"api_key": "sk-test-secret"}).status_code == 200
    changed = client.put(url, headers=headers, json={"model": "deepseek-flash"})
    assert changed.status_code == 200 and changed.json()["model"] == "deepseek-flash"
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE).execution_options(populate_existing=True))
    assert cipher().decrypt(row.description.encode()).decode() == "sk-test-secret"


def test_ai_connection_test_checks_permission_key_and_provider_result(client, headers, viewer_headers):
    url = "/api/ai-configuration/test"
    assert client.post(url, headers=viewer_headers).status_code == 403
    assert client.post(url, headers=headers).status_code == 422
    assert client.put("/api/ai-configuration", headers=headers, json={"api_key": "sk-test-secret", "model": "deepseek-chat"}).status_code == 200
    with patch("app.settings.ai_configuration.urlopen") as send:
        send.return_value.__enter__.return_value.status = 200
        send.return_value.__enter__.return_value.read.return_value = b'{"choices":[{"message":{"role":"assistant","content":"ok"}}]}'
        response = client.post(url, headers=headers)
        assert response.status_code == 200, response.text
        request = send.call_args.args[0]
        assert request.full_url == "https://api.deepseek.com/chat/completions"
        assert request.get_header("Authorization") == "Bearer sk-test-secret"
        assert b'deepseek-chat' in request.data
        assert "sk-test-secret" not in response.text
        send.side_effect = HTTPError(request.full_url, 401, "secret", {}, None)
        rejected = client.post(url, headers=headers)
        assert rejected.status_code == 422 and "密钥" in rejected.text
        assert "secret" not in rejected.text
        send.side_effect = HTTPError(request.full_url, 402, "secret", {}, None)
        assert "余额不足" in client.post(url, headers=headers).text
        send.side_effect = HTTPError(request.full_url, 429, "secret", {}, None)
        assert "频繁" in client.post(url, headers=headers).text
        send.side_effect = URLError("secret")
        failed = client.post(url, headers=headers)
        assert failed.status_code == 422 and "secret" not in failed.text


def test_training_review_edit_and_withdraw_gate_corrected_example(client, db, headers, operator_headers):
    """业务人员反馈与修改直接生效，撤回、启用与评测受权限和版本约束。"""
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.shared.ai_training import training_hint

    path = "/api/ai-training/finder"
    draft = {"feedback": "correct", "input": "找号预算一千", "output": "预算一万", "correction": "预算1000元"}
    data = {**draft, "request_id": "draft-1"}
    created = client.post(path, json=data, headers=operator_headers)
    assert created.status_code == 200, created.text
    item = created.json()
    assert item["status"] == "approved" and item["version"] == 1 and "request_id" not in item
    assert client.post(path, json=data, headers=operator_headers).json() == item
    assert client.post(path, json={**data, "correction": "改动"}, headers=operator_headers).status_code == 409
    hint = training_hint(db, "finder", draft["input"])
    assert "预算1000元" in hint and "预算一万" not in hint
    assert not training_hint(db, "finder", "找号预算一千五")
    assert not training_hint(db, "description", draft["input"])

    url = f'{path}/{item["id"]}'
    withdrawal = {"version": 1, "status": "withdrawn"}
    assert client.get(path, headers=operator_headers).status_code == 403
    assert client.post(url + "/review", json=withdrawal, headers=operator_headers).status_code == 403
    result = client.post(url + "/evaluate", json={"version": 1, "accurate": False}, headers=headers)
    assert result.json()["accurate"] is False
    assert "预算1000元" in training_hint(db, "finder", draft["input"])
    assert client.post(url + "/review", json=withdrawal, headers=headers).status_code == 409
    modified = client.put(url, json={**draft, "version": 2, "correction": "最多1000"}, headers=headers).json()
    assert modified["status"] == "approved" and modified["accurate"] is None
    assert "最多1000" in training_hint(db, "finder", draft["input"])
    removed = client.post(url + "/review", json={**withdrawal, "version": 3}, headers=headers)
    assert removed.json()["status"] == "withdrawn" and not training_hint(db, "finder", draft["input"])
    enabled = client.post(url + "/review", json={"version": 4, "status": "approved"}, headers=headers)
    assert enabled.json()["status"] == "approved" and "最多1000" in training_hint(db, "finder", draft["input"])
    logs = db.scalars(select(AuditLog).where(AuditLog.entity_id == item["id"])).all()
    assert len(logs) == 5 and all("预算" not in repr((log.before_json, log.after_json)) for log in logs)


def test_new_feedback_does_not_activate_pending_history(client, db, headers):
    """保留历史待启用状态，只有显式启用或修改该条才可参与调用。"""
    from app.domain.options import OptionSet
    from app.shared.ai_training import training_hint
    from app.shared.fixed_option_codes import AI_TRAINING_CODES

    old = {"id": "old", "version": 1, "status": "pending", "accurate": None, "game_id": None,
           "feedback": "sample", "input": "旧需求", "output": "旧样本", "correction": "",
           "updated_at": "2026-01-01T00:00:00", "updated_by": "old-user"}
    db.add(OptionSet(code=AI_TRAINING_CODES["finder"], group="SYSTEM", label="找号", editable=False, options=[old]))
    db.flush()
    path = "/api/ai-training/finder"
    data = {"input": "新需求", "output": "新样本", "feedback": "sample", "request_id": "draft"}
    assert client.post(path, json=data, headers=headers).status_code == 200
    stats = client.get(path, headers=headers).json()["stats"]
    assert stats["approved"] == stats["pending"] == 1
    assert not training_hint(db, "finder", old["input"])
    assert "新样本" in training_hint(db, "finder", "新需求")
    enabled = client.post(path + "/old/review", json={"version": 1, "status": "approved"}, headers=headers)
    assert enabled.status_code == 200 and "旧样本" in training_hint(db, "finder", old["input"])


def test_training_feedback_permissions_rates_and_private_dictionaries(client, headers, viewer_headers):
    """四类数据经专用接口隔离，人工评测和采纳率使用独立分母。"""
    from app.shared.fixed_option_codes import AI_TRAINING_CODES, GAME_KNOWLEDGE_CODE

    base = "/api/ai-training/"
    for code in [GAME_KNOWLEDGE_CODE, *AI_TRAINING_CODES.values()]:
        response = client.post("/api/option-sets", headers=headers, json={"code": code, "label": "占用", "options": []})
        assert response.status_code == 422
    sample = {"input": "确认购买意向", "output": "询价", "request_id": "one", "feedback": "sample"}
    for feature in AI_TRAINING_CODES:
        path = base + feature
        assert client.get(path, headers=viewer_headers).status_code == 403
        assert client.post(path, headers=viewer_headers, json=sample).status_code == 403
        assert client.post(path, headers=headers, json=sample).status_code == 200
        stats = client.get(path, headers=headers).json()["stats"]
        assert stats["total"] == 1 and stats["accuracy"] is None and stats["adoption_rate"] is None
    path = base + "acquisition"
    corrected = {**sample, "feedback": "correct", "request_id": "two"}
    assert client.post(path, headers=headers, json=corrected).status_code == 422
    corrected["correction"] = "有意购买"
    adopted = {**sample, "feedback": "adopt", "request_id": "three"}
    for data, accurate in [(corrected, False), (adopted, True)]:
        item = client.post(path, headers=headers, json=data).json()
        response = client.post(f'{path}/{item["id"]}/evaluate', headers=headers,
                               json={"version": 1, "accurate": accurate})
        assert response.status_code == 200
    stats = client.get(path, headers=headers).json()["stats"]
    assert stats["total"] == stats["approved"] == 3 and stats["pending"] == 0 and stats["evaluated"] == 2
    assert stats["accuracy"] == stats["adoption_rate"] == stats["correction_rate"] == 50
    public = client.get("/api/option-sets", headers=viewer_headers)
    assert public.status_code == 200
    for code in AI_TRAINING_CODES.values():
        assert code not in public.text
        assert client.get(f"/api/option-sets/{code}", headers=headers).status_code == 404
        assert client.delete(f"/api/option-sets/{code}", headers=headers).status_code == 422


def test_training_hints_respect_enabled_game_and_feature(client, db, headers):
    """显式游戏、从文本识别的唯一游戏都要匹配，歧义或游戏停用后不再引用。"""
    from app.domain.foundation import GameTypeOption
    from app.shared.ai_training import training_hint

    game = GameTypeOption(name="游戏甲")
    other = GameTypeOption(name="游戏乙")
    db.add_all([game, other])
    db.flush()
    draft = {"request_id": "ref", "game_id": game.id, "input": "游戏甲皮肤", "feedback": "sample"}
    for feature in ("artwork", "acquisition", "description"):
        path = "/api/ai-training/" + feature
        item = client.post(path, headers=headers, json={**draft, "output": f"专属{feature}"}).json()
        assert item["status"] == "approved" and item["version"] == 1
        assert f"专属{feature}" in training_hint(db, feature, draft["input"])
        assert f"专属{feature}" in training_hint(db, feature, "皮肤优先", game.id)
        assert not training_hint(db, feature, draft["input"], other.id)
        assert not training_hint(db, feature, "游戏甲和游戏乙皮肤")
    game.is_active = False
    db.flush()
    assert not training_hint(db, "artwork", draft["input"], game.id)
    invalid = {**draft, "request_id": "disabled", "output": "停用游戏"}
    assert client.post("/api/ai-training/artwork", headers=headers, json=invalid).status_code == 422
