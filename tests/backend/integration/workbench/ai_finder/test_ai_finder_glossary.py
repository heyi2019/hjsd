"""AIFINDER-01 找号简称库：按游戏分类保存、权限保护、双阶段生效与改写候选词学习。

db 标记由 client/db 夹具经 v1_engine 自动派生，不手工声明。
"""

import io
import json
from unittest.mock import patch

import pytest

from app.workbench.ai_finder.schemas import FinderFilters


def test_parse_and_search_use_confirmed_filters(client, headers):
    from app.workbench.ai_finder import service

    confirmed = {'game': '王者荣耀', 'keywords': ['天鹅'], 'exclude_keywords': ['不可改']}
    with patch.object(service, 'parse_with_ai', side_effect=AssertionError('不能重新解析')), \
         patch.object(service.client, 'call_api', side_effect=[
             {'data': {'list': [{'id': 1, 'title': '王者荣耀'}]}},
             {'data': {'list': [{'id': 1, 'title': '天鹅', 'price': '100'}]}},
             {'data': {'list': []}},
         ]):
        result = client.post('/api/ai-finder/search', headers=headers,
                             json={'requirement': '王者猴子', 'filters': confirmed})
    assert result.status_code == 200, result.text
    assert result.json()['filters']['keywords'] == ['天鹅']
    assert result.json()['matched'] == 1

    with patch.object(service.client, "call_api", side_effect=[
        {"data": {"list": [{"id": 1, "title": "王者荣耀"}]}},
        {"data": {"list": []}},
    ]) as calls, patch.object(service.glossary, "load", return_value=[]):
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


URL = "/api/ai-finder/glossary"
CAND_URL = f"{URL}/candidates"


def test_same_alias_can_be_saved_for_different_games_without_cross_matching(client, headers):
    from app.workbench.ai_finder import glossary

    entries = [
        {"alias": "龙王", "canonical": "王者龙王", "game": "王者荣耀", "type": "hero"},
        {"alias": "龙王", "canonical": "光遇龙王", "game": "光遇", "type": "item"},
    ]
    response = client.put(URL, headers=headers, json={"entries": entries})
    assert response.status_code == 200, response.text
    stored = client.get(URL, headers=headers).json()["entries"]
    assert len(stored) == 2
    assert "王者龙王" in glossary.expand_term("龙王", glossary.scope_entries(stored, "王者荣耀"))
    assert "光遇龙王" not in glossary.expand_term("龙王", glossary.scope_entries(stored, "王者荣耀"))


def test_ambiguous_alias_is_not_expanded_when_game_is_unknown():
    from app.workbench.ai_finder import glossary

    entries = [
        {"alias": "龙王", "canonical": "王者角色", "game": "王者荣耀"},
        {"alias": "龙王", "canonical": "光遇道具", "game": "光遇"},
        {"alias": "猴子", "canonical": "孙悟空", "game": "王者荣耀"},
        {"alias": "全皮", "canonical": "皮肤", "game": ""},
    ]
    unknown_game_entries = glossary.scope_entries(entries, None)
    assert glossary.expand_term("龙王", unknown_game_entries) == ["龙王"]
    assert "孙悟空" in glossary.expand_term("猴子", unknown_game_entries)
    assert glossary.expand_term("全皮", unknown_game_entries) == ["全皮", "全皮肤"]
    assert "全皮 → 全皮肤" in glossary.prompt_hint(unknown_game_entries)


def test_search_does_not_expand_ambiguous_alias_without_game(client, headers):
    from app.workbench.ai_finder import client as finder_client

    entries = [
        {"alias": "龙王", "canonical": "王者角色", "game": "王者荣耀"},
        {"alias": "龙王", "canonical": "光遇道具", "game": "光遇"},
    ]
    assert client.put(URL, headers=headers, json={"entries": entries}).status_code == 200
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


def test_candidate_with_same_alias_in_another_game_is_not_lost(client, headers):
    existing = [{"alias": "龙王", "canonical": "王者龙王", "game": "王者荣耀", "type": "hero"}]
    assert client.put(URL, headers=headers, json={"entries": existing}).status_code == 200
    candidate = {"alias": "龙王", "canonical": "光遇龙王", "game": "光遇", "type": "item"}
    assert client.post(CAND_URL, headers=headers, json=candidate).status_code == 200
    result = client.post(f"{CAND_URL}/accept", headers=headers, json={"alias": "龙王", "game": "光遇"})
    assert result.status_code == 200, result.text
    assert {(item["game"], item["canonical"]) for item in result.json()["entries"]} == {
        ("王者荣耀", "王者龙王"), ("光遇", "光遇龙王"),
    }


def test_common_alias_conflicting_with_game_specific_is_rejected_without_overwrite(client, headers):
    entries = [{"alias": "龙王", "canonical": "通用龙王", "game": "", "type": "term"}]
    assert client.put(URL, headers=headers, json={"entries": entries}).status_code == 200
    conflicting = entries + [{"alias": "龙王", "canonical": "王者龙王", "game": "王者荣耀", "type": "hero"}]
    assert client.put(URL, headers=headers, json={"entries": conflicting}).status_code == 422
    assert len(client.get(URL, headers=headers).json()["entries"]) == 1


def test_candidate_conflict_stays_pending_for_review(client, headers):
    existing = [{"alias": "龙王", "canonical": "通用龙王", "game": "", "type": "term"}]
    assert client.put(URL, headers=headers, json={"entries": existing}).status_code == 200
    candidate = {"alias": "龙王", "canonical": "游戏龙王", "game": "王者荣耀", "type": "hero"}
    assert client.post(CAND_URL, headers=headers, json=candidate).status_code == 200
    response = client.post(f"{CAND_URL}/accept", headers=headers, json={"alias": "龙王", "game": "王者荣耀"})
    assert response.status_code == 422
    assert any(item["alias"] == "龙王" for item in client.get(CAND_URL, headers=headers).json()["candidates"])


def test_candidate_is_not_removed_when_glossary_is_full(client, headers):
    from app.workbench.ai_finder.glossary import MAX_ENTRIES
    assert MAX_ENTRIES >= 5000
    entries = [{"alias": f"简称{i}", "canonical": f"标准{i}", "game": "王者荣耀"}
               for i in range(MAX_ENTRIES)]
    assert client.put(URL, headers=headers, json={"entries": entries}).status_code == 200
    candidate = {"alias": "新词", "canonical": "新标准", "game": "王者荣耀"}
    assert client.post(CAND_URL, headers=headers, json=candidate).status_code == 200
    response = client.post(f"{CAND_URL}/accept", headers=headers,
                           json={"alias": "新词", "game": "王者荣耀"})
    assert response.status_code == 422
    assert client.put(URL, headers=headers, json={"entries": entries + [candidate]}).status_code == 422
    assert len(client.get(URL, headers=headers).json()["entries"]) == MAX_ENTRIES
    assert any(item["alias"] == "新词" for item in client.get(CAND_URL, headers=headers).json()["candidates"])


def test_sample_suggest_requires_permission_and_does_not_save(client, headers, viewer_headers):
    from app.workbench.ai_finder import service

    url = "/api/ai-finder/samples/suggest"
    assert client.post(url, headers=viewer_headers, json={"requirement": "王者要猴子"}).status_code == 403
    with patch.object(service, "parse_with_ai", return_value=FinderFilters(game="王者荣耀", keywords=["孙悟空"])) as parse:
        response = client.post(url, headers=headers, json={"requirement": "王者要猴子"})
    assert response.status_code == 200, response.text
    assert response.json()["filters"]["keywords"] == ["孙悟空"]
    assert parse.call_args.kwargs["include_training_examples"] is False
    assert client.get("/api/ai-finder/samples", headers=headers).json()["items"] == []


def test_sample_suggest_rejects_model_failure(client, headers):
    with patch("app.workbench.ai_finder.service.parse_with_ai", return_value=None):
        response = client.post("/api/ai-finder/samples/suggest", headers=headers, json={"requirement": "王者要猴子"})
    assert response.status_code == 422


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
    assert created["status"] == "pending"
    review = f"{url}/{created['id']}/review"
    assert client.post(review, headers=viewer_headers, json={"version": 1, "decision": "approved"}).status_code == 403
    accepted = client.post(review, headers=headers, json={"version": 1, "decision": "approved"})
    assert accepted.status_code == 200 and accepted.json()["status"] == "approved"
    assert accepted.json()["version"] == 2
    assert client.post(review, headers=headers, json={"version": 1, "decision": "rejected"}).status_code == 409
    edited = client.put(f"{url}/{created['id']}", headers=headers, json={**payload, "version": 2})
    assert edited.status_code == 200 and edited.json()["status"] == "pending"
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


def test_training_examples_do_not_apply_to_different_game_or_opposite_requirement():
    from app.workbench.ai_finder.samples import prompt_examples

    entries = [{"requirement": "王者荣耀安卓QQ三千以内要天鹅", "expected": {"game": "王者荣耀"}, "purpose": "train"}]
    assert prompt_examples(entries, "王者荣耀安卓QQ三千以内不要天鹅") == ""
    assert prompt_examples(entries, "和平精英安卓QQ三千以内要天鹅") == ""
    assert prompt_examples(entries, "王者荣耀 安卓QQ 三千以内 要天鹅")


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
    assert first["status"] == "pending"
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


def test_search_parser_uses_only_training_examples():
    from app.workbench.ai_finder import service

    entries = [
        {"requirement": "王者安卓QQ要天鹅", "expected": {"game": "王者荣耀"}, "purpose": "train"},
        {"requirement": "王者安卓QQ要天鹅和猴子", "expected": {"game": "王者荣耀"}, "purpose": "eval"},
    ]
    with patch.object(service.samples, "load", return_value=entries), \
         patch.object(service, "_call_llm_json", return_value=FinderFilters()) as call:
        service.parse_with_ai(object(), "王者安卓QQ要天鹅", [])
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
    from app.workbench.ai_finder import service

    outputs = iter([
        {"game": "王者荣耀", **invalid_budget},
        {"game": "王者荣耀", "price_max": 3000},
    ])

    def respond(request, timeout):
        content = json.dumps(next(outputs), ensure_ascii=False)
        payload = {"choices": [{"finish_reason": "stop", "message": {"content": content}}]}
        return io.BytesIO(json.dumps(payload).encode())

    with patch.object(service, "_load_llm", return_value=("test-key", "test-model", "https://api.deepseek.com")), \
         patch.object(service._LLM_OPENER, "open", side_effect=respond):
        filters = service.parse_with_ai(None, "王者荣耀3000以内", [])
    assert filters is not None
    assert filters.price_min is None and filters.price_max == 3000


def test_search_falls_back_when_ai_repeatedly_returns_invalid_budget():
    from app.workbench.ai_finder import service

    def respond(request, timeout):
        payload = {"choices": [{"finish_reason": "stop", "message": {
            "content": '{"game":"王者荣耀","price_max":"NaN"}',
        }}]}
        return io.BytesIO(json.dumps(payload).encode())

    def website(path, params):
        if path.endswith("/game"):
            return {"data": {"list": [{"id": 1, "title": "王者荣耀"}]}}
        items = [{"id": 11, "title": "账号 A", "price": "2500"},
                 {"id": 12, "title": "账号 B", "price": "3500"}]
        return {"data": {"list": items if params["page"] == 1 else []}}

    with patch.object(service.glossary, "load", return_value=[]), \
         patch.object(service, "_load_llm", return_value=("test-key", "test-model", "https://api.deepseek.com")), \
         patch.object(service._LLM_OPENER, "open", side_effect=respond), \
         patch.object(service.client, "call_api", side_effect=website):
        filters, items, _, _, ai_parsed, notice = service.search(None, "王者荣耀3000以内", "", 20)
    assert ai_parsed is False
    assert filters.game == "王者荣耀" and filters.price_max == 3000
    assert [item.id for item in items] == [11]
    assert notice and "关键词匹配" in notice


def test_search_matches_ownership_words_without_losing_exclusions():
    from app.workbench.ai_finder import service
    from app.workbench.ai_finder.matching import matches, rank_key, requirement_match

    filters = FinderFilters(keywords=["有武则天"], exclude_keywords=["带封号"])
    good = {"title": "安卓QQ 武则天", "price": "200"}
    bad = {"title": "安卓QQ 武则天 有封号记录", "price": "200"}
    assert matches(good, filters)
    score, _, _, unverified = requirement_match(good, filters, False)
    assert score is None and unverified == ["排除:带封号"]
    assert not matches(bad, filters)
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['武则天', '天鹅之梦'])):
        required = service.parse_with_ai(None, '必须有武则天和天鹅之梦', [])
    assert not matches({'title': '武则天'}, required)
    assert not matches({'title': '天鹅之梦'}, required)
    assert matches({'title': '武则天 天鹅之梦'}, required)
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['武则天', '天鹅之梦'])):
        preferred = service.parse_with_ai(None, '必须有武则天，最好有天鹅之梦', [])
    assert matches({'title': '武则天'}, preferred)
    assert not matches({'title': '天鹅之梦'}, preferred)
    assert rank_key({'title': '武则天 天鹅之梦'}, preferred, False) < rank_key({'title': '武则天'}, preferred, False)
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['武则天', '天鹅之梦'])):
        alternatives = service.parse_with_ai(None, '必须有武则天或者天鹅之梦', [])
    assert matches({'title': '武则天'}, alternatives)
    assert matches({'title': '天鹅之梦'}, alternatives)
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['实名可改', '武则天'])):
        identity = service.parse_with_ai(None, '实名必须可改，最好有武则天', [])
    assert '必须:实名可改' in identity.keywords
    assert not matches({'title': '实名不可改 武则天'}, identity)
    assert matches({'title': '实名可改 武则天'}, identity)
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(exclude_keywords=['二次'])):
        face = service.parse_with_ai(None, '不要二次，实名必须可改', [])
    assert face.exclude_keywords == ['二次人脸']
    assert not matches({'title': '需要二次人脸验证'}, face)
    assert matches({'title': '无需二次人脸验证'}, face)
    assert requirement_match({'title': '无需二次人脸验证'}, face, False)[0] == 100
    assert requirement_match({'title': '未说明'}, face, False)[3] == ['排除:二次人脸']
    assert matches({'title': '需要二次实名'}, face)
    assert requirement_match({'title': '需要二次实名'}, face, False)[3] == ['排除:二次人脸']
    assert requirement_match({'title': '没有二次人脸记录'}, face, False)[3] == ['排除:二次人脸']
    assert requirement_match({'title': '无需二次人脸，需要二次人脸'}, face, False)[3] == ['排除:二次人脸']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(exclude_keywords=['二次实名'])):
        other = service.parse_with_ai(None, '不要二次实名', [])
    assert other.exclude_keywords == ['二次实名']
    for request in ('可以二次，实名必须可改', '二次无所谓，实名必须可改'):
        with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['二次人脸', '实名可改'])):
            allowed = service.parse_with_ai(None, request, [])
        assert allowed.keywords == ['必须:实名可改']
        assert matches({'title': '实名可改 无需二次人脸'}, allowed)
        assert matches({'title': '实名可改 需要二次人脸'}, allowed)
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(exclude_keywords=['二次'])):
        mixed = service.parse_with_ai(None, '可以二次实名，不要二次', [])
    assert mixed.exclude_keywords
    assert matches({'title': '实名可以修改 武则天'}, identity)
    assert not matches({'title': '实名不能修改 武则天'}, identity)
    unknown = {'title': '武则天'}
    assert matches(unknown, identity)
    assert '必须:实名可改' in requirement_match(unknown, identity, False)[3]
    assert '必须:实名可改' in requirement_match({'title': '实名可改，实名不可改'}, identity, False)[3]
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['实名可改', '武则天'])):
        identity = service.parse_with_ai(None, '实名可改就行，武则天最好有', [])
    assert not matches({'title': '实名不可改 武则天'}, identity)
    assert matches({'title': '实名可改 武则天'}, identity)


def test_ai_parse_preserves_skin_many_intent_when_model_returns_generic_skin():
    from unittest.mock import MagicMock
    from app.workbench.ai_finder import service

    legacy = [{"alias": "全皮", "canonical": "皮肤", "game": ""}]
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['皮肤'])):
        full = service.parse_with_ai(None, '王者荣耀全皮', legacy)
    assert full.keywords == ['全皮肤']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['英雄', '皮肤'])):
        optional = service.parse_with_ai(None, '不要求全英雄和全皮', [])
    assert optional.keywords == [] and optional.exclude_keywords == []
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['英雄', '皮肤'])):
        mixed = service.parse_with_ai(None, '不要全皮，要全英雄', [])
    assert mixed.keywords == ['全英雄'] and mixed.exclude_keywords == ['全皮肤']
    for keywords in (['英雄', '皮肤'], ['全英雄全皮'], ['全皮全英雄号'], []):
        with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=keywords)):
            both = service.parse_with_ai(None, '王者全英雄全皮', [])
        assert sorted(both.keywords) == ['全皮肤', '全英雄']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['英雄'])):
        negative = service.parse_with_ai(None, '不要全英雄', [])
    assert negative.keywords == [] and negative.exclude_keywords == ['全英雄']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=[])):
        assert service.parse_with_ai(None, '必须全皮', []).keywords == ['必须:全皮肤']
    heroes = [{"alias": "猴子", "canonical": "孙悟空", "type": "hero"}]
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['孙悟空全皮'])):
        assert service.parse_with_ai(None, '孙悟空全皮', heroes).keywords == ['孙悟空全皮']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=[])):
        excluded = service.parse_with_ai(None, '王者不要全皮肤', legacy)
    assert excluded.keywords == [] and excluded.exclude_keywords == ['全皮肤']

    parsed = FinderFilters(game="王者荣耀", keywords=["皮肤"])
    with patch.object(service, '_call_llm_json', return_value=parsed):
        result = service.parse_with_ai(None, '王者荣耀皮肤多', [])
    assert result.keywords == ['皮肤多']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(game='王者荣耀', keywords=['皮肤'])):
        result = service.parse_with_ai(None, '王者荣耀皮肤要多', [])
    assert result.keywords == ['皮肤多']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(game='王者荣耀', keywords=['皮肤'])):
        result = service.parse_with_ai(None, '王者荣耀至少500个皮肤', [])
    assert result.keywords == ['皮肤至少500个']
    def respond(request, timeout):
        limit = json.loads(request.data)['max_tokens']
        content = '' if limit <= 500 else '{"game":"王者荣耀","keywords":["皮肤多"]}'
        payload = {'choices': [{'finish_reason': 'length' if not content else 'stop', 'message': {'content': content}}]}
        response = MagicMock()
        response.__enter__.return_value.read.return_value = json.dumps(payload).encode()
        return response

    with patch.object(service, '_load_llm', return_value=('test-key', 'test-model', 'https://api.deepseek.com')), \
         patch.object(service._LLM_OPENER, 'open', side_effect=respond):
        result = service.parse_with_ai(None, '王者荣耀皮肤多', [])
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
    from app.workbench.ai_finder import service
    from app.workbench.ai_finder.matching import matches, rank_key, requirement_match

    legacy = [{"alias": "全皮", "canonical": "皮肤", "game": ""}]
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
        assert requirement_match({'title': title}, full, True, legacy)[3] == ['全皮']
        assert matches({'title': title}, FinderFilters(exclude_keywords=['全皮']), legacy)
    for title in ('安卓QQ 全皮', '【全皮号】', '全皮全英雄', '王者荣耀全皮肤账号', '全账号全皮'):
        assert requirement_match({'title': title}, full, True, legacy)[1] == ['全皮']
    assert requirement_match({'title': '王者全皮肤'}, full, True, legacy)[1] == ['全皮']
    assert requirement_match({'title': '皮肤数: 780'}, full, True, legacy)[3] == ['全皮']
    assert not matches({'title': '非全皮 700皮肤'}, full, legacy)
    assert not matches({'title': '差一款全皮'}, full, legacy)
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
        with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=parsed)):
            filters = service.parse_with_ai(None, request, [])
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
        with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['皮肤至少500个'])):
            preference = service.parse_with_ai(None, request, [])
        assert preference.keywords == ['皮肤偏好500个']
        fewer = {'title': '400皮肤', 'price': '100'}
        ideal = {'title': '500皮肤', 'price': '100'}
        assert matches(fewer, preference) and matches(ideal, preference)
        assert rank_key(ideal, preference, True) < rank_key(fewer, preference, True)
        assert requirement_match({'title': '皮肤丰富'}, preference, True)[3] == ['皮肤偏好500个']
    with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=['皮肤至少500个'])):
        minimum = service.parse_with_ai(None, '至少500个皮肤，最好皮肤500个以上', [])
    assert not matches({'title': '400皮肤'}, minimum)
    for parsed in (['皮肤500左右'], ['皮肤至少500个']):
        with patch.object(service, '_call_llm_json', return_value=FinderFilters(keywords=parsed)):
            approximate = service.parse_with_ai(None, '王者500皮左右', [])
        for title in ('400皮肤', '500皮肤', '皮肤丰富'):
            assert matches({'title': title}, approximate)
            assert requirement_match({'title': title}, approximate, True)[3] == ['皮肤500左右']


def test_search_returns_reported_skin_count_without_claiming_vague_match(client, headers):
    from app.workbench.ai_finder import service

    def upstream(path, params):
        if path.endswith('/home/game'):
            return {'data': {'list': [{'id': 1, 'title': '王者荣耀'}]}}
        return {'data': {'list': [{'id': 1, 'title': '安卓QQ', 'sub_title': '499皮肤', 'price': '100'}] if params['page'] == 1 else []}}
    with patch.object(service.client, 'call_api', side_effect=upstream):
        response = client.post('/api/ai-finder/search', headers=headers, json={
            'requirement': '王者皮肤多', 'filters': {'game': '王者荣耀', 'keywords': ['皮肤多']},
        })
    assert response.status_code == 200, response.text
    item, = response.json()['items']
    assert item['skin_count'] == 499
    assert item['match_score'] is None and item['unverified_conditions'] == ['皮肤多']
    with patch.object(service.client, 'call_api', side_effect=upstream), patch.object(service, 'parse_with_ai', return_value=None):
        fallback = client.post('/api/ai-finder/search', headers=headers, json={'requirement': '王者全皮'})
        combined = client.post('/api/ai-finder/search', headers=headers, json={'requirement': '王者全英雄全皮号'})
        budget = client.post('/api/ai-finder/search', headers=headers, json={'requirement': '王者安卓QQ 3000以内 全英雄，不要求全皮'})
    filters = budget.json()['filters']
    assert filters['platform'] == '安卓QQ' and filters['price_max'] == 3000
    assert filters['keywords'] == ['全英雄'] and filters['exclude_keywords'] == []
    assert sorted(combined.json()['filters']['keywords']) == ['全皮肤', '全英雄']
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


def test_fallback_extracts_game_budget_platform_and_exclusion():
    from app.workbench.ai_finder.service import parse_fallback

    filters = parse_fallback("王者荣耀 安卓QQ 1万以内 要猴子和天鹅 不要实名不可改")
    assert filters.game == "王者荣耀"
    assert filters.platform == "安卓QQ"
    assert filters.price_max == 10000
    assert filters.keywords == ["猴子", "天鹅"]
    assert filters.exclude_keywords == ["实名不可改"]


def test_fallback_recognizes_budget_units_and_preserves_positive_words():
    from app.workbench.ai_finder.service import parse_fallback

    filters = parse_fallback("和平精英 预算3000元，皮肤多，不要封号")
    assert filters.game == "和平精英"
    assert filters.price_max == 3000
    assert filters.keywords == ["皮肤多"]
    assert filters.exclude_keywords == ["封号"]

    ten_thousand = parse_fallback("王者荣耀 预算1.5万元 要天鹅")
    assert ten_thousand.price_max == 15000
    assert ten_thousand.keywords == ["天鹅"]


def test_fallback_recognizes_budget_ranges_without_changing_other_conditions():
    from app.workbench.ai_finder.service import parse_fallback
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


def test_fallback_recognizes_minimum_price_without_turning_it_into_maximum():
    from app.workbench.ai_finder.service import parse_fallback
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


def test_glossary_requires_permission_and_seeds_when_empty(client, headers, viewer_headers):
    assert client.get(URL, headers=viewer_headers).status_code == 403
    assert client.put(URL, headers=viewer_headers, json={"entries": []}).status_code == 403
    entries = client.get(URL, headers=headers).json()["entries"]
    assert any(item["alias"] == "天鹅" and item["canonical"] == "天鹅之梦" for item in entries)


def test_glossary_save_persists_scoped_entries_and_audit(client, headers, viewer_headers, db):
    from sqlalchemy import select
    from app.domain.foundation import AuditLog
    from app.domain.options import OptionSet
    from app.workbench.ai_finder.glossary import CODE

    payload = {"entries": [
        {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero"},
        {"alias": "全皮", "canonical": "皮肤", "game": "", "type": "term"},
    ]}
    saved = client.put(URL, headers=headers, json=payload)
    assert saved.status_code == 200, saved.text
    assert [item["alias"] for item in saved.json()["entries"]] == ["瑶瑶", "全皮"]
    assert client.get(URL, headers=headers).json()["entries"] == saved.json()["entries"]
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    assert row.options[0]["canonical"] == "瑶"
    assert db.scalars(select(AuditLog).where(AuditLog.entity_id == CODE)).all()

    assert client.put(URL, headers=headers, json={"entries": [
        {"alias": "X", "canonical": "X", "game": "", "type": "term"},
    ]}).status_code == 422
    assert client.put(URL, headers=headers, json={"entries": [
        {"alias": "  ", "canonical": "无效", "game": "", "type": "term"},
    ]}).status_code == 422
    assert client.put(URL, headers=headers, json={"entries": [
        {"alias": "A", "canonical": "B", "game": "", "type": "term"},
        {"alias": "A", "canonical": "C", "game": "", "type": "term"},
    ]}).status_code == 422


def test_glossary_seed_entries_can_be_saved_back(client, headers):
    """种子词整表可原样保存：皮肤的同名归属注册（凤求凰→李白）不被自映射校验拦截。"""
    from app.workbench.ai_finder import glossary

    seeds = glossary.SEED_ENTRIES
    assert len(seeds) > 50  # 王者荣耀词条已扩充
    payload = {"entries": seeds}
    saved = client.put(URL, headers=headers, json=payload)
    assert saved.status_code == 200, saved.text
    assert len(saved.json()["entries"]) == len(seeds)
    stored = client.get(URL, headers=headers).json()["entries"]
    fenghuang = next(item for item in stored if item["alias"] == "凤求凰")
    assert fenghuang["canonical"] == "凤求凰" and fenghuang["hero"] == "李白"


def test_glossary_scope_and_expand_are_game_aware():
    from app.workbench.ai_finder import glossary

    entries = [
        {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero"},
        {"alias": "全皮", "canonical": "皮肤", "game": "", "type": "term"},
    ]
    assert [item["alias"] for item in glossary.scope_entries(entries, "王者荣耀")] == ["瑶瑶", "全皮"]
    assert [item["alias"] for item in glossary.scope_entries(entries, "和平精英")] == ["全皮"]
    assert "瑶" in glossary.expand_term("瑶瑶", entries)
    assert "瑶瑶" in glossary.expand_term("瑶", entries)
    assert "瑶瑶 → 瑶" in glossary.prompt_hint(entries)


def test_ai_parse_prioritizes_requirement_terms_beyond_first_fifty():
    from app.workbench.ai_finder import service

    entries = [{"alias": f"无关简称{i}", "canonical": f"无关标准{i}"} for i in range(60)]
    entries += [
        {"alias": "猴子", "canonical": "孙悟空", "game": "王者荣耀", "type": "hero"},
        {"alias": "天鹅", "canonical": "天鹅之梦", "game": "王者荣耀", "type": "skin", "hero": "小乔"},
    ]
    captured = {}

    def fake_ai(db, system_prompt, user_prompt, **kwargs):
        captured["prompt"] = system_prompt
        return FinderFilters(game="王者荣耀")

    with patch.object(service, "_call_llm_json", side_effect=fake_ai):
        service.parse_with_ai(None, "王者安卓QQ，想要猴子和天鹅", entries)

    assert "猴子 → 孙悟空" in captured["prompt"]
    assert "天鹅 → 天鹅之梦（小乔的皮肤，王者荣耀）" in captured["prompt"]


def test_glossary_skin_hero_persists_and_prompt_carries_ownership(client, headers):
    """皮肤所属英雄随保存落库并在 prompt 中体现；非皮肤词的 hero 被归零。"""
    from app.workbench.ai_finder import glossary

    payload = {"entries": [
        {"alias": "天鹅", "canonical": "天鹅之梦", "game": "王者荣耀", "type": "skin", "hero": "小乔"},
        {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero", "hero": "不该保留"},
    ]}
    saved = client.put(URL, headers=headers, json=payload)
    assert saved.status_code == 200, saved.text
    skin = next(item for item in saved.json()["entries"] if item["alias"] == "天鹅")
    hero = next(item for item in saved.json()["entries"] if item["alias"] == "瑶瑶")
    assert skin["hero"] == "小乔"
    assert hero["hero"] == ""  # 英雄词不挂所属英雄

    # 重新读取确认落库（而非仅回显请求），再验证 prompt 带出归属
    stored = client.get(URL, headers=headers).json()["entries"]
    hint = glossary.prompt_hint(stored)
    assert "小乔的皮肤" in hint
    assert "天鹅 → 天鹅之梦（小乔的皮肤，王者荣耀）" in hint



def test_search_expands_synonym_and_respects_game_scope(client, headers):
    from app.workbench.ai_finder import client as finder_client

    client.put(URL, headers=headers, json={"entries": [
        {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero"},
    ]})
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
         patch("app.workbench.ai_finder.service.parse_with_ai", return_value=None), \
         patch("app.workbench.ai_finder.service.parse_fallback",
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


def test_candidate_suggest_dedupe_and_accept(client, headers, viewer_headers):
    # 用不在种子词里的 alias，避免触发「已存在不覆盖」逻辑，专注验证分组透传
    candidate = {"alias": "瑶妹妹", "canonical": "瑶", "game": "王者荣耀", "type": "hero"}
    assert client.post(CAND_URL, headers=headers, json=candidate).status_code == 200
    first = client.get(CAND_URL, headers=headers).json()["candidates"]
    assert len(first) == 1 and first[0]["hits"] == 1
    assert first[0]["type"] == "hero"  # 上报的分组必须保留，不能被吞掉

    # 同 (alias, game) 重复上报只累加次数，不产生新候选；分组/归属以后报的为准
    client.post(CAND_URL, headers=headers, json={**candidate, "type": "skin", "hero": "小乔"})
    again = client.get(CAND_URL, headers=headers).json()["candidates"]
    assert len(again) == 1 and again[0]["hits"] == 2 and again[0]["type"] == "skin"
    assert again[0]["hero"] == "小乔"  # 皮肤候选的所属英雄必须保留

    decision = {"alias": "瑶妹妹", "game": "王者荣耀"}
    assert client.post(CAND_URL + "/accept", headers=viewer_headers, json=decision).status_code == 403
    accepted = client.post(CAND_URL + "/accept", headers=headers, json=decision)
    assert accepted.status_code == 200, accepted.text
    assert all(item["alias"] != "瑶妹妹" for item in accepted.json()["candidates"])
    entries = client.get(URL, headers=headers).json()["entries"]
    adopted = next(item for item in entries if item["alias"] == "瑶妹妹")
    assert adopted["canonical"] == "瑶" and adopted["type"] == "skin"  # 采纳后分组仍保留
    assert adopted["hero"] == "小乔"  # 候选的所属英雄随采纳进入正式词库
    # 已处理的候选不能重复采纳
    assert client.post(CAND_URL + "/accept", headers=headers, json=decision).status_code == 422


def test_candidate_dismiss_keeps_glossary_unchanged(client, headers):
    client.post(CAND_URL, headers=headers, json={
        "alias": "天鹅", "canonical": "天鹅之梦", "game": "王者荣耀",
    })
    before = client.get(URL, headers=headers).json()["entries"]
    dismissed = client.post(CAND_URL + "/dismiss", headers=headers, json={
        "alias": "天鹅", "game": "王者荣耀",
    })
    assert dismissed.status_code == 200, dismissed.text
    assert dismissed.json()["candidates"] == []
    assert client.get(URL, headers=headers).json()["entries"] == before


SUPPLEMENT_URL = f"{URL}/supplement"


def test_ai_supplement_preview_requires_explicit_confirmation(client, headers):
    from app.workbench.ai_finder import service

    generated = [{"alias": "小兰", "canonical": "兰陵王", "type": "hero"}]
    with patch.object(service, "supplement_with_ai", return_value=generated):
        preview = client.post(SUPPLEMENT_URL, headers=headers, json={"game": "王者荣耀"})
    assert preview.status_code == 200, preview.text
    assert [item["alias"] for item in preview.json()["proposed"]] == ["小兰"]
    assert not any(item["alias"] == "小兰" for item in client.get(URL, headers=headers).json()["entries"])
    confirm = client.post(f"{SUPPLEMENT_URL}/confirm", headers=headers,
                          json={"game": "王者荣耀", "scope": "subject", "entries": preview.json()["proposed"]})
    assert confirm.status_code == 200, confirm.text
    assert any(item["alias"] == "小兰" for item in client.get(URL, headers=headers).json()["entries"])


def test_ai_supplement_can_preview_same_alias_for_different_game(client, headers):
    from app.workbench.ai_finder import service

    assert client.put(URL, headers=headers, json={"entries": [{"alias": "小兰", "canonical": "王者角色", "game": "王者荣耀", "type": "hero"}]}).status_code == 200
    with patch.object(service, "supplement_with_ai", return_value=[{"alias": "小兰", "canonical": "光遇角色", "type": "hero"}]):
        preview = client.post(SUPPLEMENT_URL, headers=headers, json={"game": "光遇"})
    assert preview.status_code == 200, preview.text
    assert [item["alias"] for item in preview.json()["proposed"]] == ["小兰"]
    confirm = client.post(f"{SUPPLEMENT_URL}/confirm", headers=headers, json={"game": "光遇", "entries": preview.json()["proposed"]})
    assert confirm.status_code == 200, confirm.text
    assert {(item["game"], item["canonical"]) for item in confirm.json()["entries"]} == {("王者荣耀", "王者角色"), ("光遇", "光遇角色")}


def test_ai_supplement_confirmation_rechecks_existing_words(client, headers):
    from app.workbench.ai_finder import service

    with patch.object(service, "supplement_with_ai", return_value=[{"alias": "青鸾", "canonical": "青鸾皮肤", "type": "skin", "hero": "李白"}]):
        preview = client.post(SUPPLEMENT_URL, headers=headers, json={"game": "王者荣耀", "scope": "skin", "hero": "李白"}).json()
    original = client.get(URL, headers=headers).json()["entries"]
    saved = client.put(URL, headers=headers, json={"entries": original + [{"alias": "青鸾", "canonical": "人工配置", "game": "王者荣耀", "type": "hero"}]})
    assert saved.status_code == 200, saved.text
    result = client.post(f"{SUPPLEMENT_URL}/confirm", headers=headers, json={"game": "王者荣耀", "scope": "skin", "hero": "李白", "entries": preview["proposed"]})
    assert result.status_code == 200, result.text
    assert result.json()["added"] == 0 and result.json()["skipped"] == 1
    assert next(item for item in result.json()["entries"] if item["alias"] == "青鸾")["canonical"] == "人工配置"


def test_ai_supplement_merges_without_overwrite(client, headers, viewer_headers):
    """AI 补充：非法/重复项跳过，人工词不被覆盖，新增皮肤带归属落库。"""
    from app.workbench.ai_finder import service

    assert client.post(SUPPLEMENT_URL, headers=viewer_headers,
                       json={"game": "王者荣耀"}).status_code == 403
    generated = [
        {"alias": "老夫子", "canonical": "老夫子", "type": "hero"},  # 自映射 → 跳过
        {"alias": "孔明", "canonical": "被覆盖", "type": "hero"},      # 已存在 → 跳过且不覆盖
        {"alias": "小乔", "canonical": "小乔", "type": "skin", "hero": ""},  # 皮肤无归属 → 跳过
        {"alias": "乱写", "canonical": "X", "type": "bogus"},          # 非法分组 → 跳过
        {"alias": "青莲", "canonical": "青莲剑仙", "type": "skin", "hero": "李白"},
        {"alias": "冰霜", "canonical": "冰霜恋舞曲", "type": "skin", "hero": "李白"},
    ]
    with patch.object(service, "supplement_with_ai", return_value=generated):
        result = client.post(SUPPLEMENT_URL, headers=headers,
                             json={"game": "王者荣耀", "scope": "skin", "hero": "李白", "limit": 20})
    assert result.status_code == 200, result.text
    preview = result.json()
    result = client.post(f"{SUPPLEMENT_URL}/confirm", headers=headers, json={"game": "王者荣耀", "scope": "skin", "hero": "李白", "entries": preview["proposed"]})
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["added"] == 2 and preview["skipped"] == 4
    entries = {item["alias"]: item for item in body["entries"]}
    assert entries["青莲"]["hero"] == "李白"
    assert entries["孔明"]["canonical"] == "诸葛亮"  # 人工维护词未被 AI 幻觉覆盖
    assert "老夫子" not in entries and "小乔" not in entries and "乱写" not in entries
    stored = client.get(URL, headers=headers).json()["entries"]
    assert any(item["alias"] == "冰霜" and item["hero"] == "李白" for item in stored)


def test_ai_supplement_scope_filters_by_layer(client, headers):
    """分层口径：subject 只收英雄/道具，skin 只收指定英雄的皮肤（防 AI 串类型）。"""
    from app.workbench.ai_finder import service

    generated = [
        {"alias": "新英雄甲", "canonical": "新英雄甲标准", "type": "hero"},
        {"alias": "新道具乙", "canonical": "新道具乙标准", "type": "item"},
        {"alias": "串类型皮", "canonical": "串类型皮标准", "type": "skin", "hero": "李白"},
    ]
    # subject 范围：英雄/道具收下，皮肤被拒
    with patch.object(service, "supplement_with_ai", return_value=generated):
        subject_result = client.post(SUPPLEMENT_URL, headers=headers,
                                     json={"game": "王者荣耀", "scope": "subject"})
    assert subject_result.status_code == 200, subject_result.text
    preview = subject_result.json()
    body = client.post(f"{SUPPLEMENT_URL}/confirm", headers=headers, json={"game": "王者荣耀", "scope": "subject", "entries": preview["proposed"]}).json()
    assert body["added"] == 2 and preview["skipped"] == 1
    aliases = {item["alias"] for item in body["entries"]}
    assert {"新英雄甲", "新道具乙"} <= aliases and "串类型皮" not in aliases

    # skin 范围（限定英雄=瑶）：只收瑶的皮肤，英雄/道具及非瑶皮肤被拒
    skin_generated = [
        {"alias": "瑶新皮", "canonical": "瑶新皮肤标准", "type": "skin", "hero": "李白"},  # AI 乱写归属
        {"alias": "真新皮", "canonical": "真新皮肤标准", "type": "skin", "hero": "瑶"},
        {"alias": "串英雄", "canonical": "X", "type": "hero"},
    ]
    with patch.object(service, "supplement_with_ai", return_value=skin_generated):
        skin_result = client.post(SUPPLEMENT_URL, headers=headers,
                                  json={"game": "王者荣耀", "scope": "skin", "hero": "瑶"})
    assert skin_result.status_code == 200, skin_result.text
    skin_preview = skin_result.json()
    skin_body = client.post(f"{SUPPLEMENT_URL}/confirm", headers=headers, json={"game": "王者荣耀", "scope": "skin", "hero": "瑶", "entries": skin_preview["proposed"]}).json()
    assert skin_body["added"] == 1 and skin_preview["skipped"] == 2
    added = next(item for item in skin_body["entries"] if item["alias"] == "真新皮")
    assert added["hero"] == "瑶"  # 归属被强制改为请求的英雄，不信任 AI 返回的李白


def test_ai_supplement_skin_scope_requires_hero(client, headers):
    """skin 范围未指定英雄时 422，不发起生成。"""
    from app.workbench.ai_finder import service

    with patch.object(service, "supplement_with_ai", return_value=[]) as call:
        result = client.post(SUPPLEMENT_URL, headers=headers,
                             json={"game": "王者荣耀", "scope": "skin", "hero": ""})
    assert result.status_code == 422
    assert "英雄" in result.json()["message"]
    call.assert_not_called()


def test_ai_supplement_without_llm_returns_validation(client, headers):
    """AI 未配置或生成失败时返回 422 友好文案，且不改动词库。"""
    from app.workbench.ai_finder import service

    before = client.get(URL, headers=headers).json()["entries"]
    with patch.object(service, "supplement_with_ai", return_value=None):
        result = client.post(SUPPLEMENT_URL, headers=headers, json={"game": "王者荣耀"})
    assert result.status_code == 422
    assert "AI" in result.json()["message"]
    assert client.get(URL, headers=headers).json()["entries"] == before


def test_ai_supplement_prompt_keeps_json_example_and_limit(db):
    """回归锁：prompt 含 JSON 示例花括号，limit 注入不得用 str.format（曾致 500）。"""
    from app.workbench.ai_finder import service

    captured: dict = {}

    def fake_call(session, system_prompt, user_prompt, max_tokens=500, validate=None):
        captured.update(system=system_prompt, user=user_prompt, max_tokens=max_tokens)
        return {"entries": []}

    with patch.object(service, "_call_llm_json", side_effect=fake_call):
        result = service.supplement_with_ai(db, "王者荣耀", limit=7)

    assert result == []
    assert '"entries"' in captured["system"]  # JSON 示例花括号未被 format 吞掉
    assert "最多 7 条" in captured["system"]
    assert "这些词跳过" in captured["system"]
    # subject 范围只注入英雄/道具训练词，不注入皮肤（如 天鹅）
    injected = captured["system"].split("训练库已有训练词")[1]
    assert "太白" in injected  # 英雄简称
    assert "皮碎" in injected  # 道具简称
    assert "天鹅" not in injected  # 皮肤不属 subject 范围
    # 标准词不算训练词、不跳过：李白只是标准词（alias 是「太白」），不该进跳过列表
    assert "李白" not in injected
    assert captured["user"] == "游戏：王者荣耀"
    assert "不要生成皮肤" in captured["system"]  # 默认 subject 范围
    assert captured["max_tokens"] == 4000  # 思考型模型需留足 reasoning token，否则 JSON 被截断


def test_ai_supplement_skin_prompt_targets_hero(db):
    """skin 范围：prompt 锁定该英雄皮肤、注入该英雄已有皮肤词，user 带英雄名。"""
    from app.workbench.ai_finder import service

    captured: dict = {}

    def fake_call(session, system_prompt, user_prompt, max_tokens=500, validate=None):
        captured.update(system=system_prompt, user=user_prompt, max_tokens=max_tokens)
        return {"entries": []}

    with patch.object(service, "_call_llm_json", side_effect=fake_call):
        result = service.supplement_with_ai(db, "王者荣耀", limit=5, scope="skin", hero="瑶")

    assert result == []
    assert "瑶" in captured["user"]
    assert "瑶" in captured["system"] and "皮肤" in captured["system"]
    assert "只生成英雄和道具" not in captured["system"]
    # 注入的跳过词只含瑶名下皮肤（如 遇见神鹿），不含其他英雄的皮肤（如 凤求凰→李白）
    injected = captured["system"].split("训练库已有训练词")[1]
    assert "遇见神鹿" in injected  # 瑶的皮肤训练词
    assert "凤求凰" not in injected  # 李白的皮肤，不该进瑶的范围


def test_catalog_search_tracks_aliases_without_overwriting_glossary(seeded_db):
    from app.settings.field_definitions.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.game_types import list_game_types
    from app.workbench.ai_finder import glossary, matching

    db = seeded_db
    game, other = list_game_types(db)
    original = glossary.load(db)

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
    assert glossary.load(db) == original
