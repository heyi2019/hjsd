"""AIFINDER-01 找号简称库：按游戏分类保存、权限保护、双阶段生效与改写候选词学习。

db 标记由 client/db 夹具经 v1_engine 自动派生，不手工声明。
"""

from unittest.mock import patch

from app.workbench.ai_finder.schemas import FinderFilters


URL = "/api/ai-finder/glossary"
CAND_URL = f"{URL}/candidates"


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
