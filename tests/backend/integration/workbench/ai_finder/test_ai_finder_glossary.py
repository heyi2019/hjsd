"""AIFINDER-01 游戏资料中的别名与皮肤归属用于找号解析和检索，话术样本独立启停。

db 标记由 client/db 夹具经 v1_engine 自动派生，不手工声明。
"""

import io
import json
from unittest.mock import patch

import pytest

from app.workbench.ai_finder.schemas import FinderFilters


def test_detail_verifies_collections_without_reparsing_or_fetching_other_items(client, headers):
    from app.workbench.ai_finder import requirements, service

    raw = {"id": 17, "propertyDetail": {"propertiesInfo": {"fps": [
        {"title": "英雄", "countType": "ALL", "hasNum": 125, "total": 134},
        {"title": "皮肤", "countType": "ALL", "hasNum": 900, "total": 900},
    ]}}}
    path = "/api/ai-finder/detail/17"
    conditions = {
        "matched_conditions": ["必须:全英雄"],
        "missed_conditions": ["全皮肤", "典藏", "瑶", "貂蝉", "孙尚香"],
        "unverified_conditions": ["排除:全部皮肤", "武则天"],
    }
    with patch.object(requirements, "parse_with_ai", side_effect=AssertionError("不能重新解析")), \
         patch.object(service.client, "call_api", return_value={"data": raw}) as upstream:
        response = client.post(path + "/verify", json=conditions, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json()["verification"] == {
            "match_score": None, "matched_conditions": ["全皮肤"],
            "missed_conditions": ["必须:全英雄", "典藏", "瑶", "貂蝉", "孙尚香", "排除:全部皮肤"],
            "unverified_conditions": ["武则天"],
        }
        assert upstream.call_count == 1 and upstream.call_args.args[0] == "/api/account/goods/detail"
        conditions["unverified_conditions"] = ["排除:全皮", "排除:全皮肤"]
        resolved = client.post(path + "/verify", json=conditions, headers=headers).json()
        # 与搜索共用 Python round，1/8 的得分为 12。
        assert resolved["verification"]["match_score"] == 12
        raw["propertyDetail"]["basePropertyPairs"] = [{"name": "英雄数", "value": 100}]
        conflicting = client.post(path + "/verify", json=conditions, headers=headers).json()
        assert conflicting["verification"]["unverified_conditions"] == ["必须:全英雄"]
        assert conflicting["verification"]["match_score"] is None
        plain = client.get(path, headers=headers)
        assert plain.status_code == 200 and plain.json()["id"] == 17
        assert "verification" not in plain.json()
        upstream.reset_mock()
        for invalid in ({"match_score": 99}, {"unverified_conditions": [""]},
                        {"matched_conditions": ["x" * 1024]}, {"missed_conditions": ["x"] * 1000}):
            assert client.post(path + "/verify", json={**conditions, **invalid}, headers=headers).status_code == 422
        upstream.assert_not_called()


def test_parse_and_search_use_confirmed_filters(client, headers):
    from app.workbench.ai_finder import requirements, service

    confirmed = {'game': '王者荣耀', 'keywords': ['天鹅'], 'exclude_keywords': ['不可改']}
    with patch.object(requirements, 'parse_with_ai', side_effect=AssertionError('不能重新解析')), \
         patch.object(service.client, 'call_api', side_effect=[
             {'data': {'list': [{'id': 1, 'title': '王者荣耀'}]}},
             {'data': []},  # 当前游戏没有可映射的原站属性
             {'data': {'list': [{'id': 1, 'title': '天鹅', 'price': '100'}]}},
             {'data': {'list': []}},
             {'data': {'id': 1, 'game_title': '王者荣耀', 'price': '100'}},
         ]):
        result = client.post('/api/ai-finder/search', headers=headers,
                             json={'requirement': '王者猴子', 'filters': confirmed})
    assert result.status_code == 200, result.text
    assert result.json()['filters']['keywords'] == ['天鹅']
    assert result.json()['matched'] == 1

    with patch.object(service.client, "call_api", side_effect=[
        {"data": {"list": [{"id": 1, "title": "王者荣耀"}]}},
        {"data": {"list": []}},
    ]) as calls, patch.object(service.glossary, "search_entries", return_value=[]):
        filters, *_ = service.search(None, "全皮", "https://yxjyzh.com/#/game/nnOv?id=1", 10,
                                     FinderFilters(keywords=["全皮"]))
        assert filters.game == "王者荣耀"
        assert calls.call_args.args[1]["game_id"] == "1"

    import ssl
    from urllib.error import URLError
    from app.workbench.ai_finder import macos_transport
    with patch("urllib.request.build_opener") as opener, patch.object(macos_transport.sys, "platform", "darwin"), \
         patch.object(macos_transport.socket, "gethostbyname", return_value="198.18.0.79"), \
         patch.object(macos_transport, "read_public_query", return_value=b'{"data":{"list":[]}}') as retry:
        opener.return_value.open.side_effect = URLError(ssl.SSLEOFError())
        assert service.client.call_api("/api/misc/home/game", {})["data"]["list"] == []
        retry.assert_called_once()
        opener.return_value.open.side_effect = URLError(ssl.SSLCertVerificationError())
        with pytest.raises(service.client.FinderUpstreamError):
            service.client.call_api("/api/misc/home/game", {})
        retry.assert_called_once()


def test_search_does_not_recommend_other_games_when_game_is_unknown(client, headers):
    from app.workbench.ai_finder import service

    with patch.object(service.client, 'call_api', return_value={
        'data': {'list': [{'id': 1, 'title': '王者荣耀'}]},
    }) as upstream:
        response = client.post('/api/ai-finder/search', headers=headers, json={
            'requirement': '不存在的游戏', 'filters': {'game': '不存在的游戏'},
        })
    assert response.status_code == 200
    result = response.json()
    assert result['items'] == []
    assert result['scanned'] == result['matched'] == 0
    assert '游戏' in result['notice'] and '不存在的游戏' in result['notice']
    assert upstream.call_count == 1


def test_game_resolution_prefers_exact_names_and_rejects_ambiguous_abbreviations():
    from app.workbench.ai_finder.service import _resolve_game_id

    games = [
        {'id': 2, 'title': '王者荣耀体验服', 'synonyms': '体验服'},
        {'id': 1, 'title': '王者荣耀', 'synonyms': '王者手游'},
        {'id': 3, 'title': '和平精英', 'synonyms': '吃鸡'},
    ]
    assert _resolve_game_id(games, '王者荣耀') == 1
    assert _resolve_game_id(games, '吃鸡') == 3
    assert _resolve_game_id(games, '王者') is None
    assert _resolve_game_id(games, '   ') is None


def _add_entry(db, game_name, kind, name, aliases, **kwargs):
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.games.game_types import create_game_type, list_game_types

    game = next((row for row in list_game_types(db) if row.name == game_name), None)
    if game is None:
        game = create_game_type(db, name=game_name, actor="pytest")
    draft = CatalogDraft(kind=kind, name=name, aliases=aliases, **kwargs)
    return save_entry(db, game.id, draft, "pytest")


def test_same_alias_can_be_saved_for_different_games_without_cross_matching(db):
    from app.workbench.ai_finder import glossary

    _add_entry(db, "王者荣耀", "hero", "王者龙王", ["龙王"])
    _add_entry(db, "光遇", "item", "光遇龙王", ["龙王"])
    stored = glossary.search_entries(db)
    assert "王者龙王" in glossary.expand_term("龙王", glossary.scope_entries(stored, "王者荣耀"))
    assert "光遇龙王" not in glossary.expand_term("龙王", glossary.scope_entries(stored, "王者荣耀"))
    assert "光遇龙王" in glossary.expand_term("龙王", glossary.scope_entries(stored, "光遇"))


def test_ambiguous_alias_is_not_expanded_when_game_is_unknown():
    from app.workbench.ai_finder import glossary

    entries = [
        {"alias": "龙王", "canonical": "王者角色", "game": "王者荣耀"},
        {"alias": "龙王", "canonical": "光遇道具", "game": "光遇"},
        {"alias": "猴子", "canonical": "孙悟空", "game": "王者荣耀"},
        {"alias": "全皮", "canonical": "全皮肤", "game": ""},
    ]
    unknown_game_entries = glossary.scope_entries(entries, None)
    assert glossary.expand_term("龙王", unknown_game_entries) == ["龙王"]
    assert "孙悟空" in glossary.expand_term("猴子", unknown_game_entries)
    assert glossary.expand_term("全皮", unknown_game_entries) == ["全皮", "全皮肤"]
    assert "全皮 → 全皮肤" in glossary.prompt_hint(unknown_game_entries)


def test_search_does_not_expand_ambiguous_alias_without_game(client, headers, db):
    from app.workbench.ai_finder import client as finder_client

    _add_entry(db, "王者荣耀", "hero", "王者角色", ["龙王"])
    _add_entry(db, "光遇", "item", "光遇道具", ["龙王"])
    goods = {"data": {"list": [
        {"id": 1, "title": "王者角色", "price": "100"},
        {"id": 2, "title": "光遇道具", "price": "100"},
        {"id": 3, "title": "龙王", "price": "100"},
    ]}}

    def fake_call(path, params, api_origin=None):
        if path.endswith("/goods/lists") and params["page"] == 1:
            return goods
        return {"data": {"list": []}}

    with patch.object(finder_client, "call_api", side_effect=fake_call):
        result = client.post("/api/ai-finder/search", headers=headers,
                             json={"requirement": "龙王", "filters": {"keywords": ["龙王"]}})
    assert result.status_code == 200, result.text
    assert [item["id"] for item in result.json()["items"]] == [3]


def test_sample_suggest_requires_permission_and_does_not_save(client, headers, viewer_headers):
    from app.workbench.ai_finder import requirements

    url = "/api/ai-finder/samples/suggest"
    assert client.post(url, headers=viewer_headers, json={"requirement": "王者要猴子"}).status_code == 403
    with patch.object(requirements, "parse_with_ai", return_value=FinderFilters(game="王者荣耀", keywords=["孙悟空"])) as parse:
        response = client.post(url, headers=headers, json={"requirement": "王者要猴子"})
    assert response.status_code == 200, response.text
    assert response.json()["filters"]["keywords"] == ["孙悟空"]
    assert parse.call_args.kwargs["include_training_examples"] is False
    assert client.get("/api/ai-finder/samples", headers=headers).json()["items"] == []
    with patch.object(requirements, "parse_with_ai", return_value=None):
        failed = client.post(url, headers=headers, json={"requirement": "王者要猴子"})
    assert failed.status_code == 422
    assert client.get("/api/ai-finder/samples", headers=headers).json()["items"] == []




def test_pending_training_sample_is_not_used_until_approved():
    from app.workbench.ai_finder.samples import prompt_examples

    item = {"requirement": "王者要天鹅", "expected": {"game": "王者荣耀"}, "purpose": "train", "status": "pending"}
    assert prompt_examples([item], item["requirement"]) == ""
    assert "王者要天鹅" in prompt_examples([{**item, "status": "approved"}], item["requirement"])
    assert prompt_examples([{**item, "status": "rejected"}], item["requirement"]) == ""
    assert "王者要天鹅" in prompt_examples([{k: v for k, v in item.items() if k != "status"}], item["requirement"])


def test_sample_review_version_and_edit_lifecycle(client, headers, viewer_headers):
    url = "/api/ai-finder/samples"
    payload = {"requirement": "王者要天鹅", "purpose": "train", "expected": {"game": "王者荣耀"}}
    created = client.post(url, headers=headers, json=payload).json()
    assert created["status"] == "approved"
    review = f"{url}/{created['id']}/review"
    assert client.post(review, headers=viewer_headers, json={"version": 1, "decision": "approved"}).status_code == 403
    accepted = client.post(review, headers=headers, json={"version": 1, "decision": "rejected"})
    assert accepted.status_code == 200 and accepted.json()["status"] == "rejected"
    assert accepted.json()["version"] == 2
    assert client.post(review, headers=headers, json={"version": 1, "decision": "rejected"}).status_code == 409
    edited = client.put(f"{url}/{created['id']}", headers=headers, json={**payload, "version": 2})
    assert edited.status_code == 200 and edited.json()["status"] == "approved"
    rejected = client.post(review, headers=headers, json={"version": 3, "decision": "rejected"})
    assert rejected.status_code == 200 and rejected.json()["status"] == "rejected"


def test_sample_groups_prevent_punctuation_only_duplicates(client, headers):
    url = "/api/ai-finder/samples"
    sample = {"requirement": "王者，要天鹅", "purpose": "train", "expected": {}}
    assert client.post(url, headers=headers, json=sample).status_code == 200
    assert client.post(url, headers=headers, json={**sample, "requirement": "王者要天鹅", "purpose": "validation"}).status_code == 422
    assert client.post(url, headers=headers, json={**sample, "requirement": "王者不要天鹅", "purpose": "test"}).status_code == 200


def test_historical_samples_keep_raw_data_and_are_marked_legacy(client, headers, db):
    from app.domain.options import OptionSet
    from app.workbench.ai_finder.samples import CODE

    original = [
        {"id": "one", "requirement": "王者要猴子", "expected": {}, "purpose": "train", "version": 1},
        {"id": "two", "requirement": "王者要天鹅", "expected": {}, "purpose": "eval", "version": 1},
    ]
    db.add(OptionSet(code=CODE, label="历史样本", group="SYSTEM", editable=False, options=original))
    db.flush()
    response = client.get("/api/ai-finder/samples", headers=headers)
    assert response.status_code == 200
    assert [(item["purpose"], item["status"]) for item in response.json()["items"]] == [("train", "legacy"), ("test", "legacy")]
    from sqlalchemy import select
    assert db.scalar(select(OptionSet).where(OptionSet.code == CODE)).options == original


def test_sample_duplicate_key_preserves_decimal_and_sign():
    from app.workbench.ai_finder.samples import _duplicate_key

    assert _duplicate_key("预算 1.5 万") != _duplicate_key("预算 15 万")
    assert _duplicate_key("预算 -500") != _duplicate_key("预算 500")
    assert _duplicate_key("王者，要天鹅") == _duplicate_key("王者 要天鹅")




def test_requirement_samples_protect_access_and_keep_individual_versions(client, headers, viewer_headers, db):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog

    url = "/api/ai-finder/samples"
    sample = {"requirement": "王者安卓QQ 1万以内要天鹅", "expected": {
        "game": "王者荣耀", "platform": "安卓QQ", "price_max": 10000,
        "keywords": ["天鹅之梦"], "exclude_keywords": ["实名不可改"],
    }}
    assert client.get(url, headers=viewer_headers).status_code == 403
    assert client.post(url, headers=viewer_headers, json=sample).status_code == 403
    assert client.get(url, headers=headers).json() == {"items": []}
    created = client.post(url, headers=headers, json=sample)
    assert created.status_code == 200, created.text
    first = created.json()
    assert first["requirement"] == sample["requirement"]
    assert first["expected"]["price_max"] == 10000
    assert first["version"] == 1
    assert first["purpose"] == "test"
    assert first["status"] == "approved"
    assert client.post(url, headers=headers, json={**sample, "purpose": "train"}).status_code == 422
    second = client.post(url, headers=headers, json={**sample, "requirement": "王者要猴子"}).json()
    changed = client.put(f"{url}/{first['id']}", headers=headers,
                         json={**sample, "requirement": "王者要天鹅", "version": 1})
    assert changed.status_code == 200 and changed.json()["version"] == 2
    assert client.put(f"{url}/{first['id']}", headers=headers, json={**sample, "version": 1}).status_code == 409
    assert client.delete(f"{url}/{first['id']}?version=1", headers=headers).status_code == 409
    assert len(client.get(url, headers=headers).json()["items"]) == 2
    assert client.delete(f"{url}/{first['id']}?version=2", headers=headers).json() == {"deleted": True}
    assert [item["id"] for item in client.get(url, headers=headers).json()["items"]] == [second["id"]]
    assert client.get("/api/option-sets/AI_FINDER_SAMPLES", headers=headers).status_code == 404
    assert "AI_FINDER_SAMPLES" not in client.get("/api/option-sets", headers=headers).text
    assert client.delete("/api/option-sets/AI_FINDER_SAMPLES", headers=headers).status_code == 422
    assert db.scalar(select(AuditLog).where(AuditLog.entity_type == "ai_finder_sample"))


def test_requirement_sample_examples_exclude_eval_and_unrelated():
    from app.workbench.ai_finder.samples import prompt_examples

    entries = [
        {"requirement": "王者荣耀安卓QQ三千以内要天鹅", "expected": {"game": "王者荣耀"}, "purpose": "train"},
        {"requirement": "王者荣耀安卓QQ三千以内要天鹅和猴子", "expected": {"game": "王者荣耀"}, "purpose": "eval"},
        {"requirement": "和平精英苹果微信两千以内", "expected": {"game": "和平精英"}, "purpose": "train"},
    ]
    text = prompt_examples(entries, "王者荣耀安卓QQ三千以内要天鹅和猴子")
    assert text == ""
    assert "王者荣耀安卓QQ三千以内要天鹅" in prompt_examples(entries, "王者荣耀安卓QQ三千以内要天鹅")
    assert prompt_examples(entries[:1], "王者荣耀安卓QQ三千以内不要天鹅") == ""
    assert prompt_examples(entries[:1], "和平精英安卓QQ三千以内要天鹅") == ""
    assert prompt_examples(entries[:1], "王者荣耀 安卓QQ 三千以内 要天鹅")


def test_search_parser_uses_only_training_examples():
    from app.workbench.ai_finder import model_client, requirements

    entries = [
        {"requirement": "王者安卓QQ要天鹅", "expected": {"game": "王者荣耀"}, "purpose": "train"},
        {"requirement": "王者安卓QQ要天鹅和猴子", "expected": {"game": "王者荣耀"}, "purpose": "eval"},
    ]
    with patch.object(requirements.samples, "load", return_value=entries), \
         patch.object(model_client, "call_json", return_value=FinderFilters()) as call:
        requirements.parse_with_ai(object(), "王者安卓QQ要天鹅", [])
    prompt = call.call_args.args[1]
    assert "王者安卓QQ要天鹅\"" in prompt
    assert "王者安卓QQ要天鹅和猴子" not in prompt


@pytest.mark.parametrize("invalid_budget", [
    {"price_max": -1},
    {"price_min": 5000, "price_max": 3000},
    {"price_max": "NaN"},
    {"price_min": "Infinity"},
    {"price_max": True},
])
def test_ai_retries_invalid_budget_before_accepting_result(invalid_budget):
    from app.workbench.ai_finder import model_client, requirements
    from sqlalchemy.orm import Session

    outputs = iter([
        {"game": "王者荣耀", **invalid_budget},
        {"game": "王者荣耀", "price_max": 3000},
    ])

    def respond(request, timeout):
        content = json.dumps(next(outputs), ensure_ascii=False)
        payload = {"choices": [{"finish_reason": "stop", "message": {"content": content}}]}
        return io.BytesIO(json.dumps(payload).encode())

    with patch.object(model_client, "_load_llm", return_value=("test-key", "test-model", "https://api.deepseek.com")), \
         patch.object(model_client._LLM_OPENER, "open", side_effect=respond):
        with Session() as db:
            filters = requirements.parse_with_ai(db, "王者荣耀3000以内", [], include_training_examples=False)
    assert filters is not None
    assert filters.price_min is None and filters.price_max == 3000


def test_search_falls_back_when_ai_repeatedly_returns_invalid_budget():
    from app.workbench.ai_finder import model_client, service

    def respond(request, timeout):
        payload = {"choices": [{"finish_reason": "stop", "message": {
            "content": '{"game":"王者荣耀","price_max":"NaN"}',
        }}]}
        return io.BytesIO(json.dumps(payload).encode())

    def website(path, params):
        if path.endswith("/game"):
            return {"data": {"list": [{"id": 1, "title": "王者荣耀"}]}}
        if path.endswith("/goods/detail"):
            return {"data": {"id": params["id"], "game_title": "王者荣耀", "price": "2500"}}
        items = [{"id": 11, "title": "账号 A", "price": "2500"},
                 {"id": 12, "title": "账号 B", "price": "3500"}]
        return {"data": {"list": items if params["page"] == 1 else []}}

    with patch.object(service.glossary, "search_entries", return_value=[]), \
         patch.object(model_client, "_load_llm", return_value=("test-key", "test-model", "https://api.deepseek.com")), \
         patch.object(model_client._LLM_OPENER, "open", side_effect=respond), \
         patch.object(service.client, "call_api", side_effect=website):
        filters, items, _, _, ai_parsed, notice = service.search(None, "王者荣耀3000以内", "", 20)
    assert ai_parsed is False
    assert filters.game == "王者荣耀" and filters.price_max == 3000
    assert [item.id for item in items] == [11]
    assert notice and "关键词匹配" in notice


def test_search_matches_ownership_words_without_losing_exclusions():
    from app.workbench.ai_finder import model_client, requirements
    from app.workbench.ai_finder.matching import matches, rank_key, requirement_match

    filters = FinderFilters(keywords=["有武则天"], exclude_keywords=["带封号"])
    good = {"title": "安卓QQ 武则天", "price": "200"}
    bad = {"title": "安卓QQ 武则天 有封号记录", "price": "200"}
    assert matches(good, filters)
    score, _, _, unverified = requirement_match(good, filters, False)
    assert score is None and unverified == ["排除:带封号"]
    assert not matches(bad, filters)
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['武则天', '天鹅之梦'])):
        required = requirements.parse_with_ai(None, '必须有武则天和天鹅之梦', [])
    assert not matches({'title': '武则天'}, required)
    assert not matches({'title': '天鹅之梦'}, required)
    assert matches({'title': '武则天 天鹅之梦'}, required)
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['武则天', '天鹅之梦'])):
        preferred = requirements.parse_with_ai(None, '必须有武则天，最好有天鹅之梦', [])
    assert matches({'title': '武则天'}, preferred)
    assert not matches({'title': '天鹅之梦'}, preferred)
    assert rank_key({'title': '武则天 天鹅之梦'}, preferred, False) < rank_key({'title': '武则天'}, preferred, False)
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['武则天', '天鹅之梦'])):
        alternatives = requirements.parse_with_ai(None, '必须有武则天或者天鹅之梦', [])
    assert matches({'title': '武则天'}, alternatives)
    assert matches({'title': '天鹅之梦'}, alternatives)
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['实名可改', '武则天'])):
        identity = requirements.parse_with_ai(None, '实名必须可改，最好有武则天', [])
    assert '必须:实名可改' in identity.keywords
    assert not matches({'title': '实名不可改 武则天'}, identity)
    assert matches({'title': '实名可改 武则天'}, identity)
    with patch.object(model_client, 'call_json', return_value=FinderFilters(exclude_keywords=['二次'])):
        face = requirements.parse_with_ai(None, '不要二次，实名必须可改', [])
    assert face.exclude_keywords == ['二次人脸']
    assert not matches({'title': '需要二次人脸验证'}, face)
    assert matches({'title': '无需二次人脸验证'}, face)
    assert requirement_match({'title': '无需二次人脸验证'}, face, False)[0] == 100
    assert requirement_match({'title': '未说明'}, face, False)[3] == ['排除:二次人脸']
    assert matches({'title': '需要二次实名'}, face)
    assert requirement_match({'title': '需要二次实名'}, face, False)[3] == ['排除:二次人脸']
    assert requirement_match({'title': '没有二次人脸记录'}, face, False)[3] == ['排除:二次人脸']
    assert requirement_match({'title': '无需二次人脸，需要二次人脸'}, face, False)[3] == ['排除:二次人脸']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(exclude_keywords=['二次实名'])):
        other = requirements.parse_with_ai(None, '不要二次实名', [])
    assert other.exclude_keywords == ['二次实名']
    for request in ('可以二次，实名必须可改', '二次无所谓，实名必须可改'):
        with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['二次人脸', '实名可改'])):
            allowed = requirements.parse_with_ai(None, request, [])
        assert allowed.keywords == ['必须:实名可改']
        assert matches({'title': '实名可改 无需二次人脸'}, allowed)
        assert matches({'title': '实名可改 需要二次人脸'}, allowed)
    with patch.object(model_client, 'call_json', return_value=FinderFilters(exclude_keywords=['二次'])):
        mixed = requirements.parse_with_ai(None, '可以二次实名，不要二次', [])
    assert mixed.exclude_keywords
    assert matches({'title': '实名可以修改 武则天'}, identity)
    assert not matches({'title': '实名不能修改 武则天'}, identity)
    unknown = {'title': '武则天'}
    assert matches(unknown, identity)
    assert '必须:实名可改' in requirement_match(unknown, identity, False)[3]
    assert '必须:实名可改' in requirement_match({'title': '实名可改，实名不可改'}, identity, False)[3]
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['实名可改', '武则天'])):
        identity = requirements.parse_with_ai(None, '实名可改就行，武则天最好有', [])
    assert not matches({'title': '实名不可改 武则天'}, identity)
    assert matches({'title': '实名可改 武则天'}, identity)


def test_ai_parse_preserves_skin_many_intent_when_model_returns_generic_skin():
    from sqlalchemy.orm import Session
    from unittest.mock import MagicMock
    from app.workbench.ai_finder import model_client, requirements

    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['皮肤'])):
        full = requirements.parse_with_ai(None, '王者荣耀全皮', [])
    assert full.keywords == ['全皮肤']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['英雄', '皮肤'])):
        optional = requirements.parse_with_ai(None, '不要求全英雄和全皮', [])
    assert optional.keywords == [] and optional.exclude_keywords == []
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['英雄', '皮肤'])):
        mixed = requirements.parse_with_ai(None, '不要全皮，要全英雄', [])
    assert mixed.keywords == ['全英雄'] and mixed.exclude_keywords == ['全皮肤']
    for keywords in (['英雄', '皮肤'], ['全英雄全皮'], ['全皮全英雄号'], []):
        with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=keywords)):
            both = requirements.parse_with_ai(None, '王者全英雄全皮', [])
        assert sorted(both.keywords) == ['全皮肤', '全英雄']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['英雄'])):
        negative = requirements.parse_with_ai(None, '不要全英雄', [])
    assert negative.keywords == [] and negative.exclude_keywords == ['全英雄']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=[])):
        assert requirements.parse_with_ai(None, '必须全皮', []).keywords == ['必须:全皮肤']
    heroes = [{"alias": "猴子", "canonical": "孙悟空", "type": "hero"}]
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['孙悟空全皮'])):
        assert requirements.parse_with_ai(None, '孙悟空全皮', heroes).keywords == ['孙悟空全皮']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=[])):
        excluded = requirements.parse_with_ai(None, '王者不要全皮肤', [])
    assert excluded.keywords == [] and excluded.exclude_keywords == ['全皮肤']

    parsed = FinderFilters(game="王者荣耀", keywords=["皮肤"])
    with patch.object(model_client, 'call_json', return_value=parsed):
        result = requirements.parse_with_ai(None, '王者荣耀皮肤多', [])
    assert result.keywords == ['皮肤多']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(game='王者荣耀', keywords=['皮肤'])):
        result = requirements.parse_with_ai(None, '王者荣耀皮肤要多', [])
    assert result.keywords == ['皮肤多']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(game='王者荣耀', keywords=['皮肤'])):
        result = requirements.parse_with_ai(None, '王者荣耀至少500个皮肤', [])
    assert result.keywords == ['皮肤至少500个']
    def respond(request, timeout):
        limit = json.loads(request.data)['max_tokens']
        content = '' if limit <= 500 else '{"game":"王者荣耀","keywords":["皮肤多"]}'
        payload = {'choices': [{'finish_reason': 'length' if not content else 'stop', 'message': {'content': content}}]}
        response = MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps(payload).encode()
        return response

    with patch.object(model_client, '_load_llm', return_value=('test-key', 'test-model', 'https://api.deepseek.com')), \
         patch.object(model_client._LLM_OPENER, 'open', side_effect=respond):
        with Session() as db:
            result = requirements.parse_with_ai(db, '王者荣耀皮肤多', [], include_training_examples=False)
    assert result is not None and result.keywords == ['皮肤多']


def test_qualitative_skin_request_stays_unverified_without_fixed_threshold():
    from app.workbench.ai_finder.matching import matches, requirement_match

    filters = FinderFilters(game='王者荣耀', keywords=['皮肤多', '天鹅'])
    for count in (499, 500):
        item = {'title': '安卓QQ', 'sub_title': f'{count}皮肤 天鹅', 'price': '100'}
        assert matches(item, filters)
        score, matched, missed, unverified = requirement_match(item, filters, True)
        assert score is None
        assert '天鹅' in matched and '皮肤多' not in matched
        assert '皮肤多' in unverified and '皮肤多' not in missed
    assert matches({'title': '天鹅 皮肤丰富', 'price': '100'}, filters)


def test_explicit_skin_count_compares_actual_quantity():
    from app.workbench.ai_finder import model_client, requirements
    from app.workbench.ai_finder.matching import matches, rank_key, requirement_match

    both = FinderFilters(keywords=['全英雄', '全皮肤'])
    assert requirement_match({'title': '全英雄全皮'}, both, True)[1] == both.keywords
    complete = {'title': '全英雄全皮', 'price': '3000'}
    partial = {'title': '全英雄 600皮肤', 'price': '2000'}
    unknown = {'title': '120英雄 600皮肤', 'price': '1000'}
    assert rank_key(complete, both, True) < rank_key(partial, both, True) < rank_key(unknown, both, True)
    assert requirement_match({'title': '全皮 120英雄'}, both, True)[3] == ['全英雄']
    assert requirement_match({'title': '限免全英雄'}, both, True)[1] == []
    assert requirement_match({'title': '至少120英雄'}, both, True)[3] == both.keywords
    assert not matches({'title': '全皮 非全英雄'}, both)
    assert not matches({'title': '差一个全英雄 全皮'}, both)
    assert not matches({'title': '英雄不全 全皮'}, both)
    assert requirement_match({'title': '全英雄限免'}, both, True)[1] == []
    assert not matches({'title': '英雄全齐'}, FinderFilters(exclude_keywords=['全英雄']))

    full = FinderFilters(keywords=['全皮'])
    for title in ('影全皮/空空儿全皮', '【英雄全皮】：刘禅', '全皮瑶-小魔方', '少司缘全皮，戈娅全皮'):
        assert requirement_match({'title': title}, full, True, [])[3] == ['全皮']
        assert matches({'title': title}, FinderFilters(exclude_keywords=['全皮']), [])
    for title in ('安卓QQ 全皮', '【全皮号】', '全皮全英雄', '王者荣耀全皮肤账号', '全账号全皮'):
        assert requirement_match({'title': title}, full, True, [])[1] == ['全皮']
    assert requirement_match({'title': '王者全皮肤'}, full, True, [])[1] == ['全皮']
    assert requirement_match({'title': '皮肤数: 780'}, full, True, [])[3] == ['全皮']
    assert not matches({'title': '非全皮 700皮肤'}, full, [])
    assert not matches({'title': '差一款全皮'}, full, [])
    assert matches({'title': '全皮号'}, FinderFilters(keywords=['全皮肤']))
    assert matches({'title': '非全皮'}, FinderFilters(exclude_keywords=['全皮肤']))

    filters = FinderFilters(game='王者荣耀', keywords=['皮肤至少500个'])
    assert matches({'title': '500皮肤'}, filters)
    assert not matches({'title': '499皮肤'}, filters)
    unknown = {'title': '皮肤丰富'}
    assert matches(unknown, filters)
    assert requirement_match(unknown, filters, True)[3] == ['皮肤至少500个']
    assert matches({'title': '500皮肤'}, FinderFilters(game='王者荣耀', keywords=['至少500个皮肤']))
    combined = FinderFilters(game='王者荣耀', keywords=['皮肤至少500个', '武则天'])
    assert not matches({'title': '499皮肤 武则天'}, combined)
    assert matches({'title': '500皮肤 武则天'}, combined)
    assert matches({'title': '武则天'}, combined)
    assert requirement_match({'title': '武则天'}, combined, True)[3] == ['皮肤至少500个']
    cases = [
        ('皮肤不少于500，也可以400以上', ['皮肤至少500个', '皮肤400以上'], 400, 500),
        ('皮肤至少500，最好600以上', ['皮肤至少500个', '皮肤600以上'], 500, 600),
    ]
    for request, parsed, minimum, preferred in cases:
        with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=parsed)):
            filters = requirements.parse_with_ai(None, request, [])
        assert f'皮肤至少{minimum}个' in filters.keywords
        assert f'皮肤偏好{preferred}个' in filters.keywords
        below = {'title': f'{minimum - 1}皮肤', 'price': '100'}
        acceptable = {'title': f'{minimum}皮肤', 'price': '100'}
        ideal = {'title': f'{preferred}皮肤', 'price': '100'}
        assert not matches(below, filters)
        assert matches(acceptable, filters) and matches(ideal, filters)
        assert rank_key(ideal, filters, True) < rank_key(acceptable, filters, True)
        assert requirement_match({'title': '皮肤丰富'}, filters, True)[3]
    for request in ('最好皮肤500个以上', '皮肤最好500个以上', '皮肤最好有500个以上', '最好有500个皮肤以上'):
        with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['皮肤至少500个'])):
            preference = requirements.parse_with_ai(None, request, [])
        assert preference.keywords == ['皮肤偏好500个']
        fewer = {'title': '400皮肤', 'price': '100'}
        ideal = {'title': '500皮肤', 'price': '100'}
        assert matches(fewer, preference) and matches(ideal, preference)
        assert rank_key(ideal, preference, True) < rank_key(fewer, preference, True)
        assert requirement_match({'title': '皮肤丰富'}, preference, True)[3] == ['皮肤偏好500个']
    with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=['皮肤至少500个'])):
        minimum = requirements.parse_with_ai(None, '至少500个皮肤，最好皮肤500个以上', [])
    assert not matches({'title': '400皮肤'}, minimum)
    for parsed in (['皮肤500左右'], ['皮肤至少500个']):
        with patch.object(model_client, 'call_json', return_value=FinderFilters(keywords=parsed)):
            approximate = requirements.parse_with_ai(None, '王者500皮左右', [])
        for title in ('400皮肤', '500皮肤', '皮肤丰富'):
            assert matches({'title': title}, approximate)
            assert requirement_match({'title': title}, approximate, True)[3] == ['皮肤500左右']


def test_search_returns_reported_skin_count_without_claiming_vague_match(client, headers):
    from app.workbench.ai_finder import requirements, service

    def upstream(path, params):
        if path.endswith('/home/game'):
            return {'data': {'list': [{'id': 1, 'title': '王者荣耀'}]}}
        if path in ('/api/account/game/servers', '/api/game/v2/goods/filter'):
            return {'data': []}
        if path.endswith('/goods/detail'):
            return {'data': {'id': params['id'], 'game_title': '王者荣耀', 'sub_title': '499皮肤', 'price': '100'}}
        return {'data': {'list': [{'id': 1, 'title': '安卓QQ', 'sub_title': '499皮肤', 'price': '100'}] if params['page'] == 1 else []}}
    with patch.object(service.client, 'call_api', side_effect=upstream):
        response = client.post('/api/ai-finder/search', headers=headers, json={
            'requirement': '王者皮肤多', 'filters': {'game': '王者荣耀', 'keywords': ['皮肤多']},
        })
    assert response.status_code == 200, response.text
    item, = response.json()['items']
    assert item['skin_count'] == 499
    assert item['match_score'] is None and item['unverified_conditions'] == ['皮肤多']
    with patch.object(service.client, 'call_api', side_effect=upstream), patch.object(requirements, 'parse_with_ai', return_value=None):
        fallback = client.post('/api/ai-finder/search', headers=headers, json={'requirement': '王者全皮'})
        combined = client.post('/api/ai-finder/search', headers=headers, json={'requirement': '王者全英雄全皮号，不要二次'})
        budget = client.post('/api/ai-finder/search', headers=headers, json={'requirement': '王者安卓QQ 3000以内 全英雄，不要求全皮'})
    filters = budget.json()['filters']
    assert filters['platform'] == '安卓QQ' and filters['price_max'] == 3000
    assert filters['keywords'] == ['全英雄'] and filters['exclude_keywords'] == []
    assert sorted(combined.json()['filters']['keywords']) == ['全皮肤', '全英雄']
    assert combined.json()['filters']['exclude_keywords'] == ['二次人脸']
    assert fallback.status_code == 200, fallback.text
    assert fallback.json()['filters']['keywords'] == ['全皮肤']
    assert fallback.json()['items'][0]['unverified_conditions'] == ['全皮肤']


def test_search_uses_subtitle_for_platform_and_region_consistently():
    from app.workbench.ai_finder.matching import matches, requirement_match

    filters = FinderFilters(platform="安卓QQ", region="华东一区")
    matching = {"title": "王者荣耀账号", "sub_title": "安卓QQ 华东一区", "price": "100"}
    other = {"title": "王者荣耀账号", "sub_title": "苹果微信 华东一区", "price": "100"}
    assert matches(matching, filters)
    score, matched, missed, unverified = requirement_match(matching, filters, False)
    assert score == 100 and len(matched) == 2 and not missed and not unverified
    assert not matches(other, filters)


def test_search_excludes_unknown_price_when_budget_is_required():
    from app.workbench.ai_finder.matching import matches

    filters = FinderFilters(price_max=3000)
    assert matches({"title": "账号", "price": "2999"}, filters)
    for price in (None, "", "未知", "NaN", "Infinity"):
        assert not matches({"title": "账号", "price": price}, filters)


def test_search_distinguishes_explicitly_absent_items_from_owned_items():
    from app.workbench.ai_finder.matching import matches, requirement_match

    filters = FinderFilters(keywords=["有武则天"], exclude_keywords=["封号"])
    missing = {"title": "安卓QQ 没有武则天，无封号", "price": "200"}
    present = {"title": "安卓QQ 武则天，无封号", "price": "200"}
    banned = {"title": "安卓QQ 武则天，有封号记录", "price": "200"}
    assert not matches(missing, filters)
    assert not matches(missing, FinderFilters(keywords=["有武则天"]))
    assert matches(present, filters)
    assert requirement_match(present, filters, False)[0] == 100
    assert not matches(banned, filters)
    assert matches({"title": "没有天鹅，但有武则天，无封号"}, filters)
    assert not matches({"title": "没有武则天，有封号"}, filters)
    unknown = {"title": "安卓QQ 武则天", "price": "200"}
    assert matches(unknown, filters)
    score, matched, missed, unverified = requirement_match(unknown, filters, False)
    assert score is None
    assert "排除:封号" in unverified and "排除:封号" not in matched
    assert not missed






def test_fallback_recognizes_budget_ranges_without_changing_other_conditions():
    from app.workbench.ai_finder.requirements import parse_fallback
    from app.workbench.ai_finder.matching import matches

    filters = parse_fallback("王者荣耀 安卓QQ 预算1000到3000，要天鹅，不要封号")
    assert (filters.price_min, filters.price_max) == (1000, 3000)
    assert filters.keywords == ["天鹅"]
    assert filters.exclude_keywords == ["封号"]
    assert matches({"title": "安卓QQ 天鹅", "price": "2000"}, filters)
    assert not matches({"title": "安卓QQ 天鹅", "price": "999"}, filters)
    assert not matches({"title": "安卓QQ 天鹅", "price": "3001"}, filters)
    units = parse_fallback("王者荣耀 预算1万到2万 要天鹅")
    assert (units.price_min, units.price_max) == (10000, 20000)
    shared_unit = parse_fallback("王者荣耀 预算1到2万元 要天鹅")
    assert (shared_unit.price_min, shared_unit.price_max) == (10000, 20000)
    mixed_unit = parse_fallback("王者荣耀 预算5000到1万 要天鹅")
    assert (mixed_unit.price_min, mixed_unit.price_max) == (5000, 10000)
    no_label = parse_fallback("王者荣耀 1000到3000元 要天鹅")
    assert (no_label.price_min, no_label.price_max, no_label.keywords) == (1000, 3000, ["天鹅"])
    skins = parse_fallback("王者荣耀 100到200皮肤")
    assert (skins.price_min, skins.price_max) == (None, None)
    full = parse_fallback("王者荣耀 安卓QQ 1万以内 要猴子和天鹅 不要实名不可改")
    assert (full.game, full.platform, full.price_max) == ("王者荣耀", "安卓QQ", 10000)
    assert full.keywords == ["猴子", "天鹅"] and full.exclude_keywords == ["实名不可改"]
    other = parse_fallback("和平精英 预算3000元，皮肤多，不要封号")
    assert (other.game, other.price_max, other.keywords, other.exclude_keywords) == ("和平精英", 3000, ["皮肤多"], ["封号"])
    decimal_budget = parse_fallback("王者荣耀 预算1.5万元 要天鹅")
    assert (decimal_budget.price_max, decimal_budget.keywords) == (15000, ["天鹅"])


def test_fallback_recognizes_minimum_price_without_turning_it_into_maximum():
    from app.workbench.ai_finder.requirements import parse_fallback
    from app.workbench.ai_finder.matching import matches

    for text in ("王者荣耀 预算5000以上 要天鹅", "王者荣耀 5000元以上 要天鹅"):
        filters = parse_fallback(text)
        assert (filters.price_min, filters.price_max) == (5000, None)
        assert filters.keywords == ["天鹅"]
        assert matches({"title": "天鹅", "price": "5000"}, filters)
        assert not matches({"title": "天鹅", "price": "4999"}, filters)
    normal = parse_fallback("王者荣耀 预算5000以内 要天鹅")
    assert (normal.price_min, normal.price_max) == (None, 5000)
    upper = parse_fallback("王者荣耀 预算不超过1万元 要天鹅")
    assert (upper.price_min, upper.price_max, upper.keywords) == (None, 10000, ["天鹅"])
    lower = parse_fallback("王者荣耀 价格不低于5000元 要天鹅")
    assert (lower.price_min, lower.price_max, lower.keywords) == (5000, None, ["天鹅"])


def test_glossary_scope_and_expand_are_game_aware():
    from app.workbench.ai_finder import glossary

    entries = [
        {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero"},
        {"alias": "全皮", "canonical": "全皮肤", "game": "", "type": "term"},
    ]
    assert [item["alias"] for item in glossary.scope_entries(entries, "王者荣耀")] == ["瑶瑶", "全皮"]
    assert [item["alias"] for item in glossary.scope_entries(entries, "和平精英")] == ["全皮"]
    assert "瑶" in glossary.expand_term("瑶瑶", entries)
    assert "瑶瑶" in glossary.expand_term("瑶", entries)
    assert "瑶瑶 → 瑶" in glossary.prompt_hint(entries)


def test_ai_parse_prioritizes_requirement_terms_beyond_first_fifty():
    from app.workbench.ai_finder import model_client, requirements

    entries = [{"alias": f"无关简称{i}", "canonical": f"无关标准{i}"} for i in range(60)]
    entries += [
        {"alias": "猴子", "canonical": "孙悟空", "game": "王者荣耀", "type": "hero"},
        {"alias": "天鹅", "canonical": "天鹅之梦", "game": "王者荣耀", "type": "skin", "hero": "小乔"},
    ]
    captured = {}

    def fake_ai(db, system_prompt, user_prompt, **kwargs):
        captured["prompt"] = system_prompt
        return FinderFilters(game="王者荣耀")

    with patch.object(model_client, "call_json", side_effect=fake_ai):
        requirements.parse_with_ai(None, "王者安卓QQ，想要猴子和天鹅", entries)

    assert "猴子 → 孙悟空" in captured["prompt"]
    assert "天鹅 → 天鹅之梦（小乔的皮肤，王者荣耀）" in captured["prompt"]


def test_glossary_skin_hero_persists_and_prompt_carries_ownership(db):
    """游戏资料中皮肤归属直接进入提示词，停用所属英雄后不再引用。"""
    from app.workbench.ai_finder import glossary

    hero = _add_entry(db, "王者荣耀", "hero", "小乔", ["乔妹"])
    _add_entry(db, "王者荣耀", "skin", "天鹅之梦", ["天鹅"], hero_id=hero["id"])
    stored = glossary.search_entries(db)
    assert next(item["hero"] for item in stored if item["alias"] == "天鹅") == "小乔"
    assert next(item["hero"] for item in stored if item["alias"] == "乔妹") == ""
    hint = glossary.prompt_hint(stored, "天鹅")
    assert "天鹅 → 天鹅之梦（小乔的皮肤，王者荣耀）" in hint
    _add_entry(db, "王者荣耀", "hero", "小乔", ["乔妹"],
               id=hero["id"], revision=hero["revision"], is_active=False)
    assert "天鹅" not in glossary.prompt_hint(glossary.search_entries(db), "天鹅")


def test_search_expands_synonym_and_respects_game_scope(client, headers, db):
    from app.workbench.ai_finder import client as finder_client

    _add_entry(db, "王者荣耀", "hero", "瑶", ["瑶瑶"])
    goods = {"data": {"list": [
        {"id": 1, "title": "安卓QQ", "price": "100", "sub_title": "英雄 瑶 皮肤多", "images": []},
    ]}}

    def fake_call(path, params, api_origin=None):
        if path.endswith('/home/game'):
            return {'data': {'list': [
                {'id': 1, 'title': '王者荣耀'}, {'id': 2, 'title': '和平精英'},
            ]}}
        if path.endswith("/goods/lists"):
            return goods if params["page"] == 1 else {"data": {"list": []}}
        return {"data": {"list": []}}

    with patch.object(finder_client, "call_api", side_effect=fake_call), \
         patch("app.workbench.ai_finder.requirements.parse_with_ai", return_value=None), \
         patch("app.workbench.ai_finder.requirements.parse_fallback",
               side_effect=lambda text: FinderFilters(
                   game="王者荣耀" if "王者荣耀" in text else "和平精英", keywords=["瑶瑶"])):
        hit = client.post("/api/ai-finder/search", headers=headers,
                          json={"requirement": "王者荣耀 瑶瑶", "limit": 20})
        assert hit.status_code == 200, hit.text
        assert [item["id"] for item in hit.json()["items"]] == [1]

        miss = client.post("/api/ai-finder/search", headers=headers,
                           json={"requirement": "和平精英 瑶瑶", "limit": 20})
        assert miss.status_code == 200, miss.text
        assert miss.json()["items"] == []


def test_catalog_search_tracks_aliases_without_overwriting_glossary(seeded_db):
    from app.domain.options import OptionSet
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.games.game_types import list_game_types
    from app.workbench.ai_finder import glossary, matching

    db = seeded_db
    game, other = list_game_types(db)
    assert glossary.search_entries(db) == []
    # 旧版本遗留的数据不能成为找号数据源，读取和更新游戏资料也不修改这些历史行。
    original = [{"game": game.name, "alias": "试晶", "canonical": "过期简称"}]
    retired = OptionSet(code="AI_FINDER_GLOSSARY", label="历史记录", group="SYSTEM",
                        editable=False, options=original)
    db.add(retired)
    db.flush()
    assert glossary.search_entries(db) == []

    def add(kind, name, **kwargs):
        return save_entry(db, game.id, CatalogDraft(kind=kind, name=name, **kwargs), "pytest")

    for name in ["吕布", "孙尚香"]:
        hero = add("hero", name)
        add("skin", "末日机甲", hero_id=hero["id"])
    item = add("item", "测试水晶", aliases=["试晶"])
    save_entry(db, other.id, CatalogDraft(kind="item", name="其他水晶", aliases=["试晶"]), "pytest")
    entries = glossary.search_entries(db)
    assert glossary.expand_term("试晶", glossary.scope_entries(entries, None)) == ["试晶"]
    scoped = glossary.scope_entries(entries, game.name)
    assert "测试水晶" in glossary.expand_term("试晶", scoped)
    assert matching.hero_before_full_skin("吕布", scoped)
    filters = FinderFilters(game=game.name, keywords=["吕布末日机甲"])
    assert matching.matches({"title": "吕布末日机甲"}, filters, scoped)
    assert matching.matches({"title": "吕布-末日机甲"}, filters, scoped)
    assert not matching.matches({"title": "孙尚香末日机甲"}, filters, scoped)
    add("item", "测试水晶", id=item["id"], revision=1, aliases=["晶石"])
    fresh = glossary.scope_entries(glossary.search_entries(db), game.name)
    assert "测试水晶" in glossary.expand_term("晶石", fresh)
    assert "测试水晶" not in glossary.expand_term("试晶", fresh)
    assert "过期简称" not in glossary.expand_term("试晶", fresh)
    db.refresh(retired)
    assert retired.options == original


def test_catalog_suggestions_are_scoped_and_only_selected_entries_learned(seeded_client, seeded_db, headers, viewer_headers):
    """AI 预览不落库，按英雄保存后直接参与检索，旧简称入口保持下线。"""
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.games.game_types import list_game_types
    from app.workbench.ai_finder import glossary

    game, other = list_game_types(seeded_db)
    hero = save_entry(seeded_db, game.id, CatalogDraft(kind="hero", name="李白"), "admin")
    base = f"/api/game-types/{game.id}/catalog"
    payload = {"kind": "skin", "hero_id": hero["id"], "topic": "补充传说皮肤"}
    prompt = {"entries": [{"name": "凤求凰", "aliases": ["凤凰", "凤凰", "李白"]},
                          {"name": "荣耀典藏"}, {"aliases": ["匿名"]}, {"name": "凤求凰"}]}
    with patch("app.workbench.ai_finder.model_client.call_json", return_value=prompt) as model:
        assert seeded_client.post(base + "/suggestions", headers=viewer_headers, json=payload).status_code == 403
        assert seeded_client.post(f"/api/game-types/{other.id}/catalog/suggestions", headers=headers,
                                  json=payload).status_code == 422
        model.assert_not_called()
        response = seeded_client.post(base + "/suggestions", headers=headers, json=payload)
        assert response.status_code == 200, response.text
        assert "李白" in model.call_args.args[2]
    items = response.json()
    assert len(items) == 2 and items[0]["aliases"] == ["凤凰"]
    assert "凤求凰" not in glossary.expand_term("凤凰", glossary.search_entries(seeded_db))
    saved = seeded_client.post(base + "/learn", headers=headers, json={
        "request_id": "learn-1", "source": "ai", "entries": items[:1]})
    assert saved.status_code == 200 and saved.json()["created"] == 1, saved.text
    entries = glossary.search_entries(seeded_db)
    assert "凤求凰" in glossary.expand_term("凤凰", entries)
    assert not any(e["canonical"] == "荣耀典藏" for e in entries)
    assert seeded_client.get("/api/ai-finder/glossary", headers=headers).status_code == 404


def test_import_finder_jsonl_ignores_source_ids_and_duplicates(client, headers, viewer_headers):
    path = "/api/ai-finder/samples"
    item = dict(id="old", version=8, requirement="找号预算一千", expected={"price_max": 1000}, purpose="validation")
    payload = {"items": [item, item]}
    assert client.post(path + "/import", headers=viewer_headers, json=payload).status_code == 403
    assert client.post(path + "/import", headers=headers, json=payload).json() == {"created": 1, "skipped": 1}
    saved, = client.get(path, headers=headers).json()["items"]
    assert saved["purpose"] == "validation" and saved["id"] != "old" and saved["status"] == "approved"


def test_star_catalog_alias_resolves_only_its_own_site_choice():
    """星元简称按游戏资料关联英雄，同名仅标点不同但编号不同的原站选项不能混用。"""
    from app.workbench.ai_finder.native_filters import _attribute

    variants = [("韩信飞衡青云", "飞衡青云"), ("韩信飞衡·青云", "飞衡·青云"), ("妲己蓝莓慕斯", "蓝莓慕斯")]
    entries = [dict(game="王者荣耀", type="item", canonical=name, alias=option)
               for name, short in variants for option in (name, short, "星元-" + name)]
    stars = dict(title="星元皮肤", display="TABS", uniqueId="star", groups=[
        dict(title="战士", type="ASSETS_PROPERTY",
             options=[dict(title=n, vuids=str(i)) for i, (n, _) in enumerate(variants)])])
    for title, expected in [("飞衡青云", "0"), ("飞衡·青云", "1"), ("星元-飞衡·青云", "1"),
                            ("蓝莓慕斯星元", "2"), ("蓝莓慕斯", "2")]:
        attr = _attribute(title, [stars], "王者荣耀", entries)
        assert attr and attr["v_uid"] == [expected]
    assert not _attribute("飞衡青云", [stars], "和平精英", entries)
    assert not _attribute("韩信飞衡青云", [stars], "王者荣耀", [])


def test_explicit_star_owner_overrides_a_homonymous_skin_without_widening():
    """英雄简称和星元款式被拆成多个词时，原站只查该英雄的星元。"""
    from app.workbench.ai_finder import native_filters, requirements

    entries = [
        dict(game="王者荣耀", type="hero", canonical="花木兰", alias="木兰"),
        dict(game="王者荣耀", type="skin", hero="兰陵王", canonical="荆棘舞步", alias="荆棘舞步"),
        dict(game="王者荣耀", type="item", canonical="花木兰荆棘舞步", alias="星元-花木兰荆棘舞步"),
    ]
    options = [dict(title=t, display="CHECKBOX", uniqueId=i, type="ASSETS_PROPERTY",
                    options=[dict(title=n, vuids=v)]) for t, i, n, v in [
                        ("星元皮肤", "stars", "花木兰荆棘舞步", "variant"),
                        ("稀有皮肤", "rare", "荆棘舞步", "ordinary")]]
    for text, keywords in [
        ("王者苹果微信区 木兰星元找个荆棘舞步", ["花木兰", "星元", "荆棘舞步"]),
        ("收花木兰的荆棘舞步星元", ["木兰", "荆棘舞步星元"]),
        ("木兰的星元皮肤要荆棘舞步", ["花木兰星元", "必须:荆棘舞步"]),
        ("木兰星元找个荆棘舞步", ["兰陵王荆棘舞步", "花木兰", "星元"]),
        ("木兰星元找个荆棘舞步", ["花木兰的荆棘舞步"]),
        ("王者 木兰星元荆棘舞步", ["荆棘舞步"]),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=keywords)
        requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == [("必须:" if "必须:荆棘舞步" in keywords else "") + "花木兰荆棘舞步"]
        queries = native_filters._queries({}, filters, options, entries)
        assert [json.loads(q.params["property"])[0]["v_uid"] for q in queries] == [["variant"]]
    for text in ("兰陵王荆棘舞步", "不要木兰星元荆棘舞步", "木兰星元或兰陵王荆棘舞步",
                 "木兰星元有啥都行，另要兰陵王的荆棘舞步"):
        filters = FinderFilters(game="王者荣耀", keywords=["荆棘舞步"])
        requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == ["荆棘舞步"]


def test_complete_series_uses_its_catalog_bundle_even_when_a_skin_has_the_same_name():
    """系列全收集不能退成同名单皮肤，也不强制整号满皮。"""
    from app.workbench.ai_finder import native_filters, requirements

    terms = [dict(game="王者荣耀", type="term", canonical="胡桃异想国全套", alias="胡桃异想国整套"),
             dict(game="王者荣耀", type="skin", canonical="胡桃异想国", alias="胡桃异想国", hero="米莱狄")]
    options = [dict(title="套系全皮", display="CHECKBOX", uniqueId="sets", type="ASSETS_PROPERTY",
                    options=[dict(title="胡桃异想国全套", vuids="a,b,c")])]
    for query, raw in [
        ("我想收胡桃异想国一整个系列的皮肤，要收集全的", ["胡桃异想国"]),
        ("给我找齐胡桃异想国全套", ["必须:胡桃异想国", "全套"]),
        ("整个胡桃异想国系列都要", ["胡桃异想国系列"]),
        ("胡桃异想国系列的皮肤要集齐", ["胡桃异想国", "全皮肤"]),
        ("胡桃异想国一整个系列的皮肤，要收集全的", ["米莱狄胡桃异想国", "系列全皮"]),
        ("王者，胡桃异想国全套", []),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=raw)
        requirements.preserve_intent(filters, query, terms)
        assert filters.keywords == [("必须:" if raw and raw[0].startswith("必须:") else "") + "胡桃异想国全套"]
        queries = native_filters._queries({}, filters, options, terms)
        assert [json.loads(q.params["property"])[0]["v_uid"] for q in queries] == [["a,b,c"]]
    for text in ("只想要米莱狄的胡桃异想国", "胡桃异想国系列随便一件", "胡桃异想国系列最好集齐",
                 "胡桃异想国一整个系列不要", "不要胡桃异想国全套", "胡桃异想国全套或其他都行"):
        f = FinderFilters(game="王者荣耀", keywords=["胡桃异想国"])
        requirements.preserve_intent(f, text, terms)
        assert f.keywords == ["胡桃异想国"]


def test_star_short_alias_verification_requires_hero_and_exact_item():
    """核实简称时识别款式在前的星元图鉴，英雄或款式不符不得直接判命中。"""
    from app.workbench.ai_finder import detail_review
    from app.workbench.ai_finder.schemas import FinderDetailOut, FinderVerificationIn

    detail = FinderDetailOut(id=1, game="王者荣耀", area="", server="", price="50",
                             status="已上架", title="", description="", source_url="")
    entries = [dict(game="王者荣耀", type="item", canonical=name, alias=v)
               for name, short in [("妲己蓝莓慕斯", "蓝莓慕斯"), ("韩信飞衡·青云", "飞衡·青云"),
                                   ("韩信飞衡青云", "飞衡青云")] for v in ("星元-" + name, short)]
    terms = FinderVerificationIn(matched_conditions=["必须:蓝莓慕斯", "飞衡青云", "飞衡·青云"],
                                 missed_conditions=[], unverified_conditions=[])
    group = dict(title="皮肤", countType="ALL", sps=[dict(title="品质", id=1, pvs=[dict(title="星元皮", id=2)])],
                 ups=[dict(title=t, relations=[dict(spId=1, pvId=2)]) for t in ("蓝莓慕斯-小乔", "飞衡·青云-韩信")])
    result = detail_review.verify(detail, [group], terms, entries).detail.verification
    assert result.matched_conditions == ["飞衡·青云"]
    assert set(result.unverified_conditions) == {"必须:蓝莓慕斯", "飞衡青云"}
    group["ups"][0]["title"] = "蓝莓慕斯-妲己"
    result = detail_review.verify(detail, [group], terms, entries).detail.verification
    assert "必须:蓝莓慕斯" in result.matched_conditions
