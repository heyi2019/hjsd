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
    from app.settings.ai_configuration.credentials import cipher
    from app.settings.ai_configuration.model_selection import CODE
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
    from app.settings.ai_configuration.credentials import cipher
    from app.settings.ai_configuration.model_selection import CODE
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
    with patch("app.settings.ai_configuration.deepseek.urlopen") as send:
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
