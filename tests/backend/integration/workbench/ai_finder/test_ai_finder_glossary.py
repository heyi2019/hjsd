"""AIFINDER-01 找号简称库：按游戏分类保存、权限保护、双阶段生效与改写候选词学习。

db 标记由 client/db 夹具经 v1_engine 自动派生，不手工声明。
"""

from unittest.mock import patch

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


URL = "/api/ai-finder/glossary"
CAND_URL = f"{URL}/candidates"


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
    body = result.json()
    assert body["added"] == 2 and body["skipped"] == 4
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
    body = subject_result.json()
    assert body["added"] == 2 and body["skipped"] == 1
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
    skin_body = skin_result.json()
    assert skin_body["added"] == 1 and skin_body["skipped"] == 2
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
