"""AIFINDER-01 王者候选先用详情核实，缺资料保持待核实，明确违反硬条件时剔除。"""
from unittest.mock import patch

import pytest

from app.workbench.ai_finder import client, service
from app.workbench.ai_finder.schemas import FinderFilters


def product(item_id, owned=8, total=8, *, count=400, price=1800, status="已上架"):
    return {"id": item_id, "area": "安卓QQ", "game_title": "王者荣耀", "price": price, "status_desc": status,
            "propertyDetail": {"basePropertyPairs": [{"name": "皮肤数", "value": count}],
                               "safePropertyPairs": [{"name": "实名", "value": "可二次实名"}],
                               "propertiesInfo": {"fps": [
                                   {"title": "皮肤", "countType": "ALL", "hasNum": count, "total": 972,
                                    "sps": [{"title": "英雄", "pvs": [
                                        {"title": "露娜", "hasNum": owned, "total": total},
                                        {"title": "李白", "hasNum": 10, "total": 10}]}]},
                                   {"title": "英雄", "countType": "ALL", "hasNum": 134, "total": 134},
                               ]}}}


def run_search(products, filters, *, limit=3, title="安卓QQ 露娜全皮 皮肤数:400", requirement="王者"):
    requests = []

    def request(path, params):
        assert params["account_id"] == "shop"
        if path.endswith("/home/game"):
            return {"data": {"list": [{"id": 1, "title": "王者荣耀"}]}}
        if path.endswith("/goods/lists"):
            items = [{"id": i, "title": title, "price": 1200 + i} for i in products]
            return {"data": {"list": items, "pagination": {"pages": 1}}}
        if path.endswith("/goods/detail"):
            requests.append(params["id"])
            response = products[params["id"]]
            if isinstance(response, Exception):
                raise response
            return {"data": response}
        return {"data": []}

    with patch.object(service.client, "call_api", side_effect=request), \
         patch.object(service.requirements, "parse_with_ai", return_value=filters) as parse:
        _, items, scanned, matched, _, notice = service.search(None, requirement, "https://yxjyzh.com/#/game/shop?id=1", limit)
    parse.assert_called_once()
    return items, scanned, matched, notice, sorted(requests)


def test_price_basis_checks_requested_hero_separately_from_owned_skin(monkeypatch):
    """两份图鉴都要有证据；总数不同也可比，只有皮肤或未知英雄不能比价。"""
    entries = [dict(type="hero", game="王者荣耀", alias="小乔", canonical="小乔"),
               dict(type="skin", game="王者荣耀", hero="小乔", alias="黑鹅", canonical="天鹅之梦")]
    monkeypatch.setattr(service.glossary, "search_entries", lambda _: entries)
    products = {}
    for i, price in enumerate(["1200.10", "999.99", "10"], 1):
        data = product(i, count=350 + i * 50, price=price)
        data["server"] = "默认服"
        skins, heroes = data["propertyDetail"]["propertiesInfo"]["fps"]
        skins["sps"][0].update(id=32, pvs=[{"id": 9, "title": "小乔"}])
        skins["ups"] = [{"title": "天鹅之梦", "relations": [{"spId": 32, "pvId": 9}]}]
        heroes.update(hasNum=1, ups=[{"title": "小乔" if i != 3 else "李白"}])
        products[i] = data
    filters = FinderFilters(game="王者荣耀", keywords=["必须:小乔", "必须:天鹅之梦"])
    items, _, _, _, _ = run_search(products, filters, title="安卓QQ 小乔 天鹅之梦")
    assert [item.id for item in items] == [2, 1]
    assert items[0].price_basis == items[1].price_basis
    assert items[0].price_basis.model_dump() == {"area": "安卓QQ", "server": "默认服", "identity": "可二次实名"}
    products[4] = product(4)
    items, *_, calls = run_search(products, filters, title="安卓QQ 小乔 天鹅之梦")
    assert calls == [1, 2, 3] and items[-1].id == 4
    assert items[-1].match_score is None
    assert set(items[-1].unverified_conditions) == {"必须:小乔", "必须:天鹅之梦"}
    del products[4]
    products[1]["propertyDetail"]["propertiesInfo"]["fps"][1].pop("ups")
    products[2]["propertyDetail"]["propertiesInfo"]["fps"][0]["ups"][0]["relations"] = []
    items, *_ = run_search(products, filters, title="安卓QQ 小乔 天鹅之梦")
    assert len(items) == 2 and all(i.price_basis is None and i.match_score is None for i in items)


def test_partial_hero_album_cannot_disprove_requested_hero_or_qualify_for_comparison(monkeypatch):
    """属性写了更多英雄时，图鉴缺项不能据以剔除；明确列出的英雄仍可核对。"""
    entries = [dict(type="hero", game="王者荣耀", alias="小乔", canonical="小乔")]
    monkeypatch.setattr(service.glossary, "search_entries", lambda _: entries)
    products = {i: product(i, price=price) for i, price in enumerate(["800", "1200", "0"], 1)}
    for i, data in products.items():
        data["server"] = "默认服"
        data["propertyDetail"]["basePropertyPairs"].append({"name": "英雄数", "value": 131})
        data["propertyDetail"]["propertiesInfo"]["fps"][1].update(
            hasNum=1, ups=[{"title": "李白" if i == 1 else "小乔"}])
    items, *_ = run_search(products, FinderFilters(game="王者荣耀", keywords=["必须:小乔"]), title="小乔")
    by_id = {item.id: item for item in items}
    assert by_id[1].unverified_conditions == ["必须:小乔"] and by_id[1].price_basis is None
    assert by_id[2].price_basis is not None and by_id[3].price_basis is None


def test_relax_only_explicit_preferences_and_refresh_skin_count_from_detail():
    """无完全匹配时允许低于偏好，详情仍守住必选、皮肤下限和预算。"""
    filters = FinderFilters(game="王者荣耀", platform="安卓QQ", price_max=2000,
                            keywords=["必须:露娜全皮", "皮肤至少350个", "皮肤偏好500个", "天鹅之梦"])
    items, *_ = run_search({1: product(1, count=410), 2: product(2, price=2001), 3: product(3, count=349)},
                           filters, title="安卓QQ 露娜全皮 皮肤数:510",
                           requirement="王者必须露娜全皮，至少350个皮肤，最好500个，优先有天鹅之梦")
    assert [i.id for i in items] == [1]
    assert set(items[0].missed_conditions) == set(items[0].preferences) == {"皮肤偏好500个", "天鹅之梦"}
    assert items[0].match_score < 100


def test_review_top_three_removes_wrong_hero_and_refills_from_list():
    """明确缺少露娜皮肤的号不能用李白全皮代替，补位不额外扫描详情。"""
    filters = FinderFilters(game="王者荣耀", keywords=["必须:露娜全皮", "皮肤至少350个"])
    items, scanned, matched, notice, calls = run_search(
        {1: product(1, 7), 2: product(2), 3: product(3, count=260), 4: product(4), 5: product(5)}, filters)
    assert calls == [1, 2, 3]
    assert (scanned, matched) == (5, 3)
    assert [item.id for item in items] == [2, 4, 5]
    assert items[0].match_score == 100 and items[0].price == "1800"
    assert "剔除 2" in notice and "详情" in notice


def test_review_does_not_promote_inconsistent_or_failed_details():
    """图鉴与资料阈值冲突、详情断连时保留候选并标出待核实，证据充分者排前。"""
    filters = FinderFilters(game="王者荣耀", keywords=["皮肤至少400个"])
    conflict = product(1)
    conflict["propertyDetail"]["basePropertyPairs"][0]["value"] = 395
    items, _, matched, notice, _ = run_search({1: conflict, 2: client.FinderUpstreamError("网络异常"), 3: product(3)}, filters)
    assert matched == 3 and items[0].id == 3 and items[0].match_score == 100
    for item in items[1:]:
        assert item.match_score is None and "皮肤至少400个" in item.unverified_conditions
    assert "待核实" in notice


@pytest.mark.parametrize("reason", ["price", "sold", "real_name", "excluded", "platform"])
def test_review_excludes_unavailable_or_contradictory_goods(reason):
    """详情确认超预算、已下架、实名冲突、命中排除或平台不符时移除。"""
    data = product(1)
    if reason == "price":
        data["price"] = 3001
    if reason == "sold":
        data["status_desc"] = "已下架"
    if reason == "real_name":
        data["propertyDetail"]["safePropertyPairs"][0]["value"] = "不可二次实名"
    if reason == "platform":
        data["area"] = "苹果微信"
    filters = FinderFilters(game="王者荣耀", price_max=3000, platform="安卓QQ", keywords=["必须:实名可改"],
                            exclude_keywords=["全英雄"] if reason == "excluded" else [])
    items, _, matched, _, calls = run_search({1: data}, filters, limit=1)
    assert calls == [1] and not items and matched == 0


def test_manual_review_distinguishes_hero_collection_and_account_collection(client, headers):
    """展开复核与自动复核同源，个人全皮和整号全皮独立判断。"""
    conditions = {"matched_conditions": ["全皮肤"], "missed_conditions": [],
                  "unverified_conditions": ["必须:露娜全皮", "排除:李白全皮", "小乔全皮", "全英雄"]}
    with patch.object(service.client, "call_api", return_value={"data": product(42)}):
        result = client.post("/api/ai-finder/detail/42/verify", headers=headers, json=conditions)
    assert result.status_code == 200
    check = result.json()["verification"]
    assert check["matched_conditions"] == ["必须:露娜全皮", "全英雄"]
    assert check["missed_conditions"] == ["全皮肤", "排除:李白全皮"]
    assert check["unverified_conditions"] == ["小乔全皮"] and check["match_score"] is None


def test_review_checks_skin_owner_and_excluded_skins(client, headers):
    """同名皮肤仅认对应英雄，缺少完整清单不能从未提及推断没有。"""
    data = product(43)
    skins = data["propertyDetail"]["propertiesInfo"]["fps"][0]
    skins["sps"][0].update(id=32, pvs=[{"title": "吕布", "id": 1}, {"title": "孙尚香", "id": 2}])
    skins["ups"] = [{"title": "末日机甲", "relations": [{"spId": 32, "pvId": 2}]}]
    entries = [dict(type="skin", game="王者荣耀", name="末日机甲", hero=hero,
                    alias=hero + "末日机甲", canonical=hero + "末日机甲") for hero in ("吕布", "孙尚香")]
    conditions = {"matched_conditions": ["必须:吕布末日机甲"], "missed_conditions": [],
                  "unverified_conditions": ["排除:孙尚香末日机甲"]}
    with patch.object(service.client, "call_api", return_value={"data": data}), \
         patch.object(service.glossary, "search_entries", return_value=entries):
        check = client.post("/api/ai-finder/detail/43/verify", headers=headers, json=conditions).json()["verification"]
    assert check["missed_conditions"] == ["排除:孙尚香末日机甲"]
    assert check["unverified_conditions"] == ["必须:吕布末日机甲"]


def test_review_removes_only_requested_skin_set_when_disproved():
    """只有一个普通关键词时也不能留下详情已证伪的候选，任选时保留满足另一项的号。"""
    data = product(1, 5)
    items, _, matched, *_ = run_search({1: data}, FinderFilters(game="王者荣耀", keywords=["露娜全皮"]))
    assert not items and matched == 0
    items, *_ = run_search({1: data}, FinderFilters(game="王者荣耀", keywords=["露娜全皮", "李白全皮"]))
    assert items[0].missed_conditions == ["露娜全皮"] and "李白全皮" in items[0].matched_conditions


def test_review_keeps_usable_detail_when_screenshots_are_malformed():
    """第三方截图格式异常不应影响有效图鉴，核实后的皮肤数与卡片一致。"""
    data = product(1, count=420)
    data["propertyDetail"]["gameImage"] = "无"
    data["propertyDetail"]["propertiesInfo"]["fps"][0]["gameImage"] = []
    items, *_ = run_search({1: data}, FinderFilters(game="王者荣耀", keywords=["必须:露娜全皮"]))
    assert items[0].skin_count == 420 and items[0].match_score == 100


def test_review_timeout_never_claims_a_match_or_reuses_late_result(monkeypatch):
    """超时返回待核实，不等待慢请求，也不对迟到的响应二次回写。"""
    from concurrent.futures import Future
    from app.workbench.ai_finder import detail_review

    slow = Future()
    slow.set_running_or_notify_cancel()
    monkeypatch.setattr(detail_review, "REVIEW_SECONDS", 0)
    with patch.object(detail_review._POOL, "submit", return_value=slow):
        items, _, _, notice, _ = run_search({1: product(1)}, FinderFilters(game="王者荣耀", keywords=["露娜全皮"]))
    slow.set_result(None)
    assert items[0].match_score is None and "露娜全皮" in items[0].unverified_conditions and "待核实" in notice


def test_reopening_after_timeout_restores_game_and_rechecks_hero_skin(client, headers):
    """详情读取恢复后能重新核验游戏与带英雄名的皮肤，不沿用超时状态。"""
    data = product(55)
    skins = data["propertyDetail"]["propertiesInfo"]["fps"][0]
    skins["sps"][0].update(id=32, pvs=[{"title": "小乔", "id": 7}])
    skins["ups"] = [{"title": "天鹅之梦", "relations": [{"spId": 32, "pvId": 7}]}]
    entries = [dict(type="skin", game="王者荣耀", name="天鹅之梦", hero="小乔", alias="黑鹅", canonical="天鹅之梦")]
    conditions = {"matched_conditions": [], "missed_conditions": [],
                  "unverified_conditions": ["游戏:王者荣耀", "必须:小乔天鹅之梦"]}
    with patch.object(service.client, "call_api", return_value={"data": data}), \
         patch.object(service.glossary, "search_entries", return_value=entries):
        check = client.post("/api/ai-finder/detail/55/verify", headers=headers, json=conditions).json()["verification"]
    assert check["match_score"] == 100 and check["matched_conditions"] == conditions["unverified_conditions"]
