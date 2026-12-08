"""AIFINDER-01 找号简称库：按游戏分类保存、权限保护与匹配/解析双阶段生效。

db 标记由 client/db 夹具经 v1_engine 自动派生，不手工声明。
"""

from unittest.mock import patch

from app.workbench.ai_finder.schemas import FinderFilters


URL = "/api/ai-finder/glossary"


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
