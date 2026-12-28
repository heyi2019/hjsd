"""AIFINDER-01 选号网原生条件按目标游戏匹配，保留本地复核、排除和任选语义。"""
import json
from unittest.mock import patch

import pytest

from app.workbench.ai_finder import client, service
from app.workbench.ai_finder.schemas import FinderFilters


def test_native_number_bounds_intersect_instead_of_keeping_only_first():
    """同一个输入框的上下限取交集，冲突不能回退无条件列表。"""
    field = dict(display="INPUT", method="NUMBER", type="NORMAL_PROPERTY", puid="pfs", title="皮肤数")
    for words, expected in (
        (["皮肤至少300个", "皮肤最多300个"], "300-300"),
        (["必须:皮肤最多360个", "皮肤至少300个"], "300-360"),
        (["皮肤数250到410", "皮肤至少300个", "皮肤最多370个"], "300-370"),
    ):
        filters = FinderFilters(game="王者荣耀", keywords=words)
        query, = service.native_filters._queries({}, filters, [field], [])
        assert json.loads(query.params["property"])[0]["v_uid"] == expected
        assert query.keywords == frozenset(words)
    filters = FinderFilters(game="王者荣耀", keywords=["皮肤至少320个", "皮肤最多310个"])
    assert not service.native_filters._queries({}, filters, [field], [])


@pytest.fixture
def directory_request():
    client._directory.cache_clear()
    try:
        with patch("urllib.request.build_opener") as opener:
            yield opener
    finally:
        client._directory.cache_clear()


def test_game_directory_timeout_cache_and_live_goods(monkeypatch, directory_request):
    """游戏目录直连等待 35 秒，按站点和账号隔离，商品不缓存。"""
    clock = [0]
    monkeypatch.setattr(client, "monotonic", lambda: clock[0])
    account = {"account_id": "test-a"}
    games = [{"id": 1, "title": "王者荣耀"}]
    opener = directory_request
    request = opener.return_value.open
    request.return_value.__enter__.return_value.read.return_value = json.dumps({"data": {"list": games}}).encode()
    first = client.call_api(client.GAME_DIRECTORY, account)
    assert request.call_args.kwargs["timeout"] == 35
    assert opener.call_args.args[0].proxies == {}
    first["data"]["list"].clear()
    clock[0] = 599
    assert client.call_api(client.GAME_DIRECTORY, account)["data"]["list"] == games
    assert request.call_count == 1
    clock[0] = 600
    client.call_api(client.GAME_DIRECTORY, account)
    client.call_api(client.GAME_DIRECTORY, {"account_id": "test-b"})
    client.call_api(client.GAME_DIRECTORY, account, "https://other.example")
    assert request.call_count == 4
    for _ in range(2):
        client.call_api("/api/account/goods/lists", account)
    assert request.call_count == 6
    assert request.call_args.kwargs["timeout"] == 12


def test_failed_game_directory_can_retry_immediately(directory_request):
    """超时、站点报错和空目录都不能污染后续找号。"""
    account = {"account_id": "test-retry"}
    with patch.object(client.macos_transport, "eligible", return_value=False):
        opener = directory_request
        request = opener.return_value.open
        request.side_effect = TimeoutError()
        with pytest.raises(client.FinderUpstreamError, match="游戏目录响应超时"):
            client.call_api(client.GAME_DIRECTORY, account)
        request.side_effect = None
        games = {"list": [{"id": 1, "title": "王者荣耀"}]}
        for payload in ({"status": 1, "data": games}, {"data": {"list": []}}, {"data": "invalid"}):
            request.return_value.__enter__.return_value.read.return_value = json.dumps(payload).encode()
            with pytest.raises(client.FinderUpstreamError, match="游戏目录不可用"):
                client.call_api(client.GAME_DIRECTORY, account)
        request.return_value.__enter__.return_value.read.return_value = json.dumps({"data": games}).encode()
        assert client.call_api(client.GAME_DIRECTORY, account)["data"] == games


AREAS = [{"id": 51, "title": "苹果微信", "servers": [{"id": 71, "title": "28区"}]}]
PROPERTIES = [
    {"uniqueId": "3#1", "title": "皮肤数", "puid": "pfs", "display": "INPUT",
     "method": "NUMBER", "type": "NORMAL_PROPERTY"},
    {"uniqueId": "4#26", "title": "实名", "display": "RADIO", "method": "RADIO",
     "type": "SECURITY_PROPERTY", "options": [{"title": "可二次实名", "vuids": "shiming-kxg"}]},
    {"uniqueId": "11#0", "display": "TABS", "method": None, "title": "法师", "groups": [
        {"title": "小乔", "type": "RELATION_PROPERTY", "puid": "pifu", "options": [
            {"title": "小乔天鹅之梦", "vuids": "pifu-a"}, {"title": "小乔青蛇", "vuids": "pifu-b"}]}]},
    {"uniqueId": "22#0", "display": "TABS", "method": None, "title": "套系全皮", "groups": [
        {"title": "英雄全皮", "type": "RELATION_PROPERTY_MAX",
         "options": [{"title": "露娜全皮", "vuids": "pifu-l1,pifu-l2"}]}]},
]
TERMS = [dict(game="王者荣耀", type="skin", hero="小乔", name="天鹅之梦", alias="黑鹅", canonical="天鹅之梦")]


@pytest.fixture
def website(monkeypatch):
    calls = []
    data = {"servers": AREAS, "filter": PROPERTIES, "items": []}

    def request(path, params):
        assert params["account_id"] == "shop"
        if path == "/api/misc/home/game":
            return {"data": {"list": [{"id": 9, "title": "王者荣耀"}]}}
        if path == "/api/account/goods/detail":
            heroes = [{"title": "露娜", "hasNum": 8, "total": 8}] if params["id"] == 1 else []
            return {"data": {"id": params["id"], "game_title": "王者荣耀",
                             "propertyDetail": {"propertiesInfo": {"fps": [
                                 {"title": "皮肤", "countType": "ALL", "sps": [{"title": "英雄", "pvs": heroes}]}]}}}}
        assert params["game_id"] == "9"
        if path == "/api/account/game/servers":
            return {"data": data["servers"]}
        if path == "/api/game/v2/goods/filter":
            assert params["show_search"] == 1
            if isinstance(data["filter"], Exception):
                raise data["filter"]
            return {"data": data["filter"]}
        assert path == "/api/account/goods/lists"
        calls.append(params.copy())
        if data.get("reject") and "property" in params:
            return {"success": False, "status": 400}
        items = data["items"]
        return {"data": {"list": items(params) if callable(items) else items if params["page"] == 1 else []}}

    monkeypatch.setattr(client, "call_api", request)
    monkeypatch.setattr(service.glossary, "search_entries", lambda db: TERMS)
    return data, calls


def search(filters, *, ai=False, text="王者找号"):
    with patch.object(service.requirements, "parse_with_ai", return_value=filters) as parse:
        result = service.search(None, text, "https://yxjyzh.com/#/game/shop?id=9", 20, None if ai else filters)
        assert parse.called == ai
        return result


def test_preferred_skin_can_fall_back_without_loosening_budget_platform_or_exclusions(website):
    """原站只有偏好属性时也能找到备选，同样执行区服、预算、排除及手改必选条件。"""
    data, calls = website
    data["items"] = lambda params: [] if "property" in params or params["page"] > 1 else [
        {"id": 1, "price": 1200, "title": "苹果微信28区"},
        {"id": 2, "price": 1400, "title": "苹果微信28区"},
        {"id": 3, "price": 900, "title": "苹果微信29区"},
        {"id": 4, "price": 800, "title": "苹果微信28区 青蛇"}]
    filters = FinderFilters(game="王者荣耀", platform="苹果微信", region="28区", price_max=1300,
                            keywords=["天鹅之梦"], exclude_keywords=["青蛇"])
    text = "王者苹果微信28区1300以内，最好有黑鹅，不要青蛇"
    _, items, *_ = search(filters, ai=True, text=text)
    assert [item.id for item in items] == [1]
    assert items[0].preferences == ["天鹅之梦"]
    assert "property" in calls[0] and any("property" not in call for call in calls)
    assert all(call["price_end"] == "1300" and call["server_id"] == 71 for call in calls)
    filters.keywords = ["必须:天鹅之梦"]
    assert not search(filters, text=text)[1]


@pytest.mark.parametrize("ai", [True, False])
def test_native_filters_use_game_directory_before_paging_and_recheck_locally(website, ai):
    """自然语言及手改条件都查原站，按游戏解析区服、价格及属性，每页保留筛选并核验排除。"""
    data, calls = website
    data["items"] = [
        {"id": 1, "price": 1100, "title": "苹果微信28区 小乔天鹅之梦 皮肤数: 420 实名可改"},
        {"id": 2, "price": 1100, "title": "苹果微信28区 小乔天鹅之梦 皮肤数: 420 实名可改 有二次人脸"},
        {"id": 3, "price": 3000, "title": "苹果微信28区 小乔天鹅之梦 皮肤数: 420 实名可改"},
    ]
    filters = FinderFilters(game="王者荣耀", platform="苹果微信", region="28区", price_min=999.5, price_max=2000,
                            keywords=["必须:黑鹅", "必须:实名可改", "皮肤至少400个"], exclude_keywords=["二次人脸"])
    _, items, _, _, parsed, _ = search(filters, ai=ai)
    assert parsed == ai and [item.id for item in items] == [1]
    assert [c["page"] for c in calls] == [1, 2]
    for call in calls:
        assert (call["area_id"], call["server_id"], call["price_start"], call["price_end"]) == (51, 71, "999.5", "2000")
        assert sorted(json.loads(call["property"]), key=lambda x: x["p_uid"]) == [
            dict(p_uid="11#0", v_uid=["pifu-a"], method=None, type="RELATION_PROPERTY"),
            dict(p_uid="4#26", v_uid=["shiming-kxg"], method="RADIO", type="SECURITY_PROPERTY"),
            dict(p_uid="pfs", v_uid="400-", method="NUMBER", type="NORMAL_PROPERTY"),
        ]


def test_native_single_hero_collection_keeps_missing_evidence_pending(website):
    """只用对应英雄的整套选项，保留标题未写的待核实项，剔除明确否定。"""
    data, calls = website
    data["items"] = [{"id": 1, "title": "露娜全皮"}, {"id": 2, "title": "安卓QQ"},
                     {"id": 3, "title": "没有露娜全皮"}]
    _, items, *_ = search(FinderFilters(game="王者荣耀", keywords=["必须:露娜全皮"]))
    assert json.loads(calls[0]["property"]) == [
        dict(p_uid="22#0", v_uid=["pifu-l1,pifu-l2"], method=None, type="RELATION_PROPERTY_MAX")]
    assert [item.id for item in items] == [1, 2]
    assert items[1].match_score is None and items[1].unverified_conditions == ["必须:露娜全皮"]
    calls.clear()
    search(FinderFilters(game="王者荣耀", keywords=["全英雄", "全皮肤", "皮肤偏好400个"], exclude_keywords=["青蛇"]))
    assert all("property" not in call for call in calls)


def test_native_alternatives_are_not_sent_as_a_required_pair(website):
    """两个普通皮肤按任选分查并去重，明确必须时才合并为一组。"""
    data, calls = website

    def goods(params):
        if params["page"] > 1:
            return []
        values = json.loads(params["property"])[0]["v_uid"]
        return [{"id": 3, "title": "小乔天鹅之梦 小乔青蛇"},
                {"id": 1, "title": "小乔天鹅之梦"} if values == ["pifu-a"] else {"id": 2, "title": "小乔青蛇"}]

    data["items"] = goods
    _, items, *_ = search(FinderFilters(game="王者荣耀", keywords=["天鹅之梦", "青蛇"]))
    assert sorted(i.id for i in items) == [1, 2, 3]
    assert all(len(json.loads(c["property"])[0]["v_uid"]) == 1 for c in calls)
    calls.clear()
    search(FinderFilters(game="王者荣耀", keywords=["必须:天鹅之梦", "必须:青蛇"]))
    assert json.loads(calls[0]["property"])[0]["v_uid"] == ["pifu-a", "pifu-b"]


@pytest.mark.parametrize("failure", ["metadata", "rejected"])
def test_native_filter_failure_preserves_local_constraints(website, failure):
    """上游筛选不可用时明确提示，仍核验原条件，不能沿用失败请求的命中证据。"""
    data, calls = website
    if failure == "metadata":
        data["filter"] = client.FinderUpstreamError("暂不可用")
    else:
        data["reject"] = True
    data["items"] = [{"id": 1, "title": "小乔青蛇", "price": 800}, {"id": 2, "title": "小乔", "price": 600}]
    _, items, _, _, _, notice = search(FinderFilters(game="王者荣耀", price_max=900, keywords=["必须:青蛇"]))
    assert [item.id for item in items] == [1]
    assert "property" not in calls[-1] and notice and "本地" in notice


def test_native_price_and_collection_ranges_remain_separate(website):
    """皮肤区间和预算分别下发，区间外的商品在本地再次剔除。"""
    data, calls = website
    data["items"] = [{"id": 1, "price": 1200, "title": "皮肤数: 360"},
                     {"id": 2, "price": 1200, "title": "皮肤数: 410"}]
    _, items, *_ = search(FinderFilters(game="王者荣耀", price_max=1500, keywords=["皮肤350到400个"]))
    assert [i.id for i in items] == [1]
    assert calls[0]["price_end"] == "1500"
    assert json.loads(calls[0]["property"])[0]["v_uid"] == "350-400"


def test_native_ambiguous_skin_and_unknown_region_never_guess_ids(website):
    """不同英雄同名皮肤只接受有明确归属的查询，缺少区号时保留平台并本地核区。"""
    data, calls = website
    groups = [{"title": hero, "puid": "pifu", "type": "RELATION_PROPERTY",
               "options": [{"title": hero + "末日机甲", "vuids": "pifu-" + key}]}
              for hero, key in [("吕布", "a"), ("孙尚香", "b")]]
    data["filter"] = [dict(PROPERTIES[2], groups=groups)]
    data["items"] = [{"id": 1, "title": "苹果微信 35区 吕布末日机甲"}, {"id": 2, "title": "苹果微信 28区 孙尚香末日机甲"}]
    _, items, *_ = search(FinderFilters(game="王者荣耀", platform="苹果微信", region="35区", keywords=["末日机甲"]))
    assert [i.id for i in items] == [1]
    assert calls[0]["area_id"] == 51 and not {"server_id", "property"}.intersection(calls[0])
    calls.clear()
    search(FinderFilters(game="王者荣耀", keywords=["吕布末日机甲"]))
    assert json.loads(calls[0]["property"])[0]["v_uid"] == ["pifu-a"]


def test_native_finder_uses_site_order_for_known_decoration_and_rank_aliases(website):
    """原站天幕和段位的选项顺序、简称与知识库不同，必须传到对应的筛选组。"""
    data, calls = website
    data["filter"] = [
        {"uniqueId": "24#0", "display": "TABS", "groups": [
            {"title": "限定天幕", "type": "ASSETS_PROPERTY",
             "options": [{"title": "四时如故天幕", "vuids": "sky"}]}]},
        {"uniqueId": "17#0", "title": "段位", "display": "RADIO", "method": "RADIO",
         "type": "NORMAL_PROPERTY", "options": [{"title": "星耀", "vuids": "rank"}]},
    ]
    terms = [dict(game="王者荣耀", type="item", alias="四时如故天幕", canonical="天幕-四时如故"),
             dict(game="王者荣耀", type="term", alias="星耀", canonical="至尊星耀")]
    with patch.object(service.glossary, "search_entries", return_value=terms):
        search(FinderFilters(game="王者荣耀", keywords=["必须:天幕-四时如故", "必须:至尊星耀"]))
    assert {a["p_uid"]: a["v_uid"] for a in json.loads(calls[0]["property"])} == {
        "24#0": ["sky"], "17#0": ["rank"]}


def test_native_account_level_and_face_cover_use_exact_choices(website):
    """贵族等级与人脸包赔按原站单选匹配，二次人脸不映射到二次实名。"""
    data, calls = website
    data["filter"] = [*PROPERTIES,
                      dict(PROPERTIES[1], uniqueId="2#3", title="贵族等级", type="NORMAL_PROPERTY",
                           options=[{"title": "V10", "vuids": "gzdj-V10"}]),
                      dict(PROPERTIES[1], uniqueId="6#31", title="人脸包赔",
                           options=[{"title": "支持", "vuids": "sfzcrlbp-zhichi"}])]
    data["items"] = [{"id": 1, "title": "贵族等级10 支持人脸包赔"},
                     {"id": 2, "title": "贵族等级10 不支持人脸包赔"}]
    _, items, *_ = search(FinderFilters(game="王者荣耀", keywords=["必须:贵族等级10", "必须:人脸包赔"],
                                       exclude_keywords=["二次人脸"]))
    assert [item.id for item in items] == [1]
    assert [row["v_uid"] for row in json.loads(calls[0]["property"])] == [["gzdj-V10"], ["sfzcrlbp-zhichi"]]


@pytest.mark.parametrize("text,guess,expected", [
    ("预算3000以内", {"price_min": 3000}, {"price_end": "3000"}),
    ("预算不低于3000", {"price_max": 3000}, {"price_start": "3000"}),
    ("预算3000到3000元", {}, {"price_start": "3000", "price_end": "3000"}),
    ("预算2500到3000元", {"price_min": 3000}, {"price_start": "2500", "price_end": "3000"}),
])
def test_native_budget_preserves_explicit_bounds_and_clears_equal_opposite_guess(website, text, guess, expected):
    """模型把单边预算方向弄反时只发正确的一边，明确给出的闭区间保留两端。"""
    _, calls = website
    parsed = FinderFilters(game="王者荣耀", **guess)
    service.requirements._preserve_constraints(parsed, text)
    search(parsed)
    assert {k: v for k, v in calls[0].items() if k.startswith("price_")} == expected


def test_numeric_bounds_are_combined_and_not_sent_as_optional_alternatives(website):
    """王者各类数量的下限、上限和区间要在同一次查询生效，不扩到任意一个即可。"""
    data, calls = website
    data["filter"] = [dict(PROPERTIES[0], title=title, puid=uid)
                      for title, uid in [("总场次", "zcc"), ("传说皮肤数", "cspfs"), ("皮肤数", "pfs")]]
    search(FinderFilters(game="王者荣耀", keywords=["总场次至少1800", "传说皮肤数最多8", "皮肤150到240个"]))
    assert len(calls) == 1
    assert {v["p_uid"]: v["v_uid"] for v in json.loads(calls[0]["property"])} == {
        "zcc": "1800-", "cspfs": "-8", "pfs": "150-240"}


def test_empty_native_result_explains_scope_without_dropping_filter(website):
    """明确区分原站空列表与本地剔除，原站没有返回时不取消条件重搜。"""
    data, calls = website
    data["filter"] = [dict(PROPERTIES[1], title="人脸包赔", options=[{"title": "支持", "vuids": "yes"}])]
    _, items, scanned, _, _, notice = search(FinderFilters(game="王者荣耀", keywords=["人脸包赔"]))
    assert not items and scanned == 0 and len(calls) == 1
    assert "选号站" in (notice or "") and "未返回商品" in notice
    data["items"] = [{"id": 3, "title": "不支持人脸包赔"}]
    _, items, scanned, _, _, notice = search(FinderFilters(game="王者荣耀", keywords=["人脸包赔"]))
    assert not items and scanned == 1 and "未返回商品" not in (notice or "")


def test_king_real_name_opportunity_has_positive_meaning_only_in_context(website):
    """买家询问剩余的二次实名机会时按可改筛选，裸词、否定和单纯接受时不推断。"""
    _, calls = website
    for text in ("王者还剩一次二次实名机会", "王者，有没有还可以二次实名的？"):
        result = FinderFilters(game="王者荣耀", keywords=["二次实名"])
        service.requirements.preserve_intent(result, text, [])
        search(result)
        assert json.loads(calls[-1]["property"])[0]["v_uid"] == ["shiming-kxg"]
    for text in ("王者二次实名", "王者，不要二次实名", "王者，可以二次实名", "王者，已经没有二次实名机会"):
        result = FinderFilters(game="王者荣耀", keywords=["二次实名"])
        service.requirements.preserve_intent(result, text, [])
        assert result.keywords == ["二次实名"]


def test_natural_combination_uses_intersection_but_not_for_optional_or_manual(website):
    """客户同时要两个条件时取交集，保留任选、偏好和手工条件的原有语义。"""
    data, calls = website
    data["filter"] = [*PROPERTIES, dict(PROPERTIES[1], title="贵族等级", uniqueId="2#3",
                                       type="NORMAL_PROPERTY", options=[{"title": "V8", "vuids": "vip8"}])]
    filters = FinderFilters(game="王者荣耀", keywords=["实名可改", "V8"])
    for text in ("王者，实名还能改，贵族要八级", "王者，要实名可改还得有V8"):
        calls.clear()
        search(filters, text=text, ai=True)
        assert len(calls) == 1
        assert {a["p_uid"] for a in json.loads(calls[0]["property"])} == {"4#26", "2#3"}
    for text, ai in [("王者，实名可改或者V8，两个任选", True), ("王者，实名可改，最好有V8", True),
                     ("王者，实名可改和V8都要", False)]:
        calls.clear()
        search(filters, text=text, ai=ai)
        assert any(len(json.loads(r.get("property", "[]"))) == 1 for r in calls)


def test_king_hero_uses_hero_id_instead_of_badge_alias_and_omits_category(website, monkeypatch):
    """解锁英雄时优先英雄页的英雄标识，稀有英雄类别文字不能成为第二项硬条件。"""
    data, calls = website
    terms = [dict(type="hero", game="王者荣耀", canonical="夏洛特", alias="夏洛特")]
    monkeypatch.setattr(service.glossary, "search_entries", lambda db: terms)
    data["filter"] = [
        dict(uniqueId="20#22", title="稀有英雄", display="CHECKBOX", method="MULTI",
             type="MULTIPLE_PROPERTY_VALUE", options=[dict(title="夏洛特", vuids="guobiao1-xlt")]),
        dict(uniqueId="23#0", title="英雄", display="TABS", groups=[
            dict(title="稀有", puid="yingxiong", type="RELATION_PROPERTY",
                 options=[dict(title="夏洛特", vuids="yingxiong-xlt")])])]
    filters = FinderFilters(game="王者荣耀", keywords=["必须:稀有英雄", "必须:夏洛特"])
    service.requirements.preserve_intent(filters, "王者我就要稀有英雄夏洛特", terms)
    assert filters.keywords == ["必须:夏洛特"]
    search(filters)
    assert json.loads(calls[0]["property"])[0]["v_uid"] == ["yingxiong-xlt"]


def test_king_rank_with_game_count_cannot_use_count_only_page(website):
    """原站已有段位和场次的交集，不能混入只有场次而没有指定段位的候选。"""
    data, calls = website
    data["filter"] = [
        dict(PROPERTIES[0], title="总场次", puid="zcc"),
        dict(PROPERTIES[1], title="段位", uniqueId="17#1911",
             type="NORMAL_PROPERTY", options=[dict(title="传奇王者", vuids="duanwei-cqwz")])]
    search(FinderFilters(game="王者荣耀", keywords=["传奇王者", "总场次至少5000"]),
           text="王者的号，排位传奇王者，至少打了五千场", ai=True)
    assert len(calls) == 1 and len(json.loads(calls[0]["property"])) == 2


def test_king_star_variant_uses_star_category_even_if_regular_skin_has_same_name(website):
    """星元后缀和英文空格不能使条件错进同名普通皮肤或退回全量查询。"""
    data, calls = website
    data["filter"] = [
        dict(PROPERTIES[2], groups=[dict(title="公孙离", puid="pifu", type="RELATION_PROPERTY",
                                        options=[dict(title="公孙离HelloKitty", vuids="base")])]),
        dict(PROPERTIES[2], title="星元皮肤", uniqueId="18#0", groups=[
            dict(title="射手", puid="pifu", type="ASSETS_PROPERTY",
                 options=[dict(title="公孙离HelloKitty", vuids="star")])])]
    search(FinderFilters(game="王者荣耀", keywords=["公孙离Hello Kitty星元"]))
    assert json.loads(calls[0]["property"])[0]["v_uid"] == ["star"]


def test_king_series_full_skin_is_not_a_hero_or_an_account_collection():
    """有完整套系词条时将系列全皮指向该套系，英雄的全皮、未知名称保持原义。"""
    terms = [dict(type="term", game="王者荣耀", canonical="五虎上将全套", alias="五虎上将整套"),
             dict(type="hero", game="王者荣耀", canonical="韩信", alias="韩跳跳")]
    for word in ["五虎上将全皮", "五虎上将系列全皮肤", "五虎上将满皮"]:
        result = FinderFilters(game="王者荣耀", keywords=["必须:" + word, "韩信全皮", "未知全皮"])
        service.requirements.preserve_intent(result, "王者，五虎上将系列一套不缺", terms)
        assert result.keywords == ["必须:五虎上将全套", "韩信全皮", "未知全皮"]
    other = FinderFilters(game="王者荣耀", keywords=["韩信（王者荣耀）", "未知（王者荣耀）"])
    service.requirements.preserve_intent(other, "王者荣耀，想要韩信", terms)
    assert other.keywords == ["韩信", "未知（王者荣耀）"]


def test_king_roles_do_not_turn_play_style_into_an_extra_required_asset():
    """买家说自己玩游走时，指定的两款辅助皮肤要同时查，角色分类不再作为必备资产。"""
    terms = [dict(type="skin", game="王者荣耀", canonical=name, alias=name)
             for name in ("鸣野蒿", "五谷丰年")]
    result = FinderFilters(game="王者荣耀", keywords=["辅助", "鸣野蒿", "五谷丰年"])
    service.requirements.preserve_intent(result, "王者我平时玩游走，鸣野蒿和五谷丰年都要", terms)
    assert result.keywords == ["鸣野蒿", "五谷丰年"]
    single = FinderFilters(game="王者荣耀", keywords=["辅助"])
    service.requirements.preserve_intent(single, "王者想找个辅助号", terms)
    assert single.keywords == ["辅助"]


def test_king_collaboration_series_is_the_catalog_set_not_account_full_skins():
    """联动修饰词不改变套系，用户点名的联动全皮不能扩大到整号。"""
    terms = [dict(type="term", game="王者荣耀", canonical="名侦探柯南全套", alias="名侦探柯南整套")]
    result = FinderFilters(game="王者荣耀", keywords=["名侦探柯南联动全皮"])
    service.requirements.preserve_intent(result, "王者，名侦探柯南联动全皮", terms)
    assert result.keywords == ["名侦探柯南全套"]


def test_king_parallel_face_guarantee_does_not_return_hero_only_list(website):
    """既要包赔又要指定英雄时不放宽为其中一项，明确任选时仍可返回仅有英雄的号。"""
    data, calls = website
    data["filter"] = [
        dict(PROPERTIES[1], title="人脸包赔", uniqueId="6#31", options=[dict(title="支持", vuids="yes")]),
        dict(PROPERTIES[2], title="英雄", uniqueId="23#0", groups=[
            dict(title="稀有", puid="yingxiong", type="RELATION_PROPERTY",
                 options=[dict(title="韩信", vuids="yingxiong-hanxin")])])]

    def available(params):
        if params["page"] > 1 or "yes" in params.get("property", ""):
            return []
        return [{"id": 1, "title": "韩信", "price": 800}]

    data["items"] = available
    filters = FinderFilters(game="王者荣耀", keywords=["人脸包赔", "韩信"])
    for text in ("王者既保人脸包赔又解锁韩信", "王者人脸包赔和韩信缺一不行", "王者人脸包赔加韩信，两项都满足"):
        calls.clear()
        _, items, scanned, _, _, _ = search(filters, text=text, ai=True)
        assert not items and not scanned and len(calls) == 1
        assert len(json.loads(calls[0]["property"])) == 2
    assert search(filters, text="王者，人脸包赔或韩信二选一", ai=True)[1]


def test_king_joint_assets_use_all_for_explicit_conjunctions_but_keep_choice():
    """并且、也要有、都集齐表达同时需要，任选、偏好和可有可无不能被收紧。"""
    for a, b, text in [
        ("大国标赵云", "赵云全皮", "找王者赵云是大国标，并且他的皮也要齐"),
        ("五虎上将全套", "五岳全套", "我想王者五虎上将和五岳都集齐的"),
        ("天鹅之梦", "凤求凰", "王者天鹅之梦想要，凤求凰也要有"),
        ("天鹅之梦", "凤求凰", "天鹅之梦得有，凤求凰也得有"),
        ("天鹅之梦", "凤求凰", "王者天鹅之梦和凤求凰一起带的"),
        ("天鹅之梦", "凤求凰", "王者天鹅之梦和凤求凰凑一对"),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=[a, b])
        assert service.requirements.joint_requirements(filters, text)
        for request in (f"王者{a}或{b}都可以", f"王者要{a}并且最好有{b}", f"王者{a}和{b}不用都集齐"):
            assert not service.requirements.joint_requirements(filters, request)


def test_king_catalog_rank_game_suffix_only_removed_for_known_ranks(website):
    """模型附加的游戏括号不妨碍段位和皮肤数交集，陌生名称不擅自改写。"""
    data, calls = website
    data["filter"] = [PROPERTIES[0], dict(PROPERTIES[1], title="段位", uniqueId="17#1911",
                     type="NORMAL_PROPERTY", options=[dict(title="钻石", vuids="duanwei-zs")])]
    filters = FinderFilters(game="王者荣耀", keywords=["必须:钻石（王者荣耀）", "皮肤至少300个"])
    service.requirements.preserve_intent(filters, "王者钻石排位，皮肤起码300个", [])
    assert filters.keywords[0] == "必须:钻石"
    search(filters)
    assert len(calls) == 1 and len(json.loads(calls[0]["property"])) == 2
    other = FinderFilters(game="王者荣耀", keywords=["流星(王者荣耀)"])
    service.requirements.preserve_intent(other, "王者流星", [])
    assert other.keywords == ["流星(王者荣耀)"]


def test_king_second_identity_change_is_one_constraint_not_face_recognition():
    """明确二次改实名不重复生成二次实名限制，二次人脸和实名可改仍独立判断。"""
    for query in ("王者希望我能二次改实名", "王者想自己实名，得能二次改"):
        filters = FinderFilters(game="王者荣耀", keywords=["实名可改", "二次实名", "皮肤至少250个"])
        service.requirements.preserve_intent(filters, query, [])
        assert filters.keywords == ["实名可改", "皮肤至少250个"]
    for query in ("王者，实名不能二次改", "王者二次改价", "王者能接受二次实名"):
        filters = FinderFilters(game="王者荣耀", keywords=["二次实名"])
        service.requirements.preserve_intent(filters, query, [])
        assert filters.keywords == ["二次实名"]


def test_king_conjunction_and_second_identity_ignore_unrelated_negation():
    """预算不限不撤销必选，排除刷脸不会同时否定用户要求的可改实名。"""
    filters = FinderFilters(game="王者荣耀", keywords=["李白", "韩信"])
    assert service.requirements.joint_requirements(filters, "李白和韩信都要有，预算不限")
    for text in ("王者，能二次改实名，不要刷脸", "王者，实名还能二次改，预算不限"):
        filters = FinderFilters(game="王者荣耀", keywords=["二次实名"], exclude_keywords=["二次人脸"])
        service.requirements.preserve_intent(filters, text, [])
        assert filters.keywords == ["实名可改"] and filters.exclude_keywords == ["二次人脸"]


def test_king_rank_context_is_not_a_separate_game_mode_requirement():
    """买家提排位场景和明确段位时不追加模型臆造的模式限制，原话点名模式时保留。"""
    for term in ("必须:至尊星耀", "星耀", "钻石"):
        filters = FinderFilters(game="王者荣耀", keywords=[term, "必须:排位赛", "李白"])
        query = "买王者和对象排位，段位要" + term.removeprefix("必须:") + "还得有李白"
        service.requirements.preserve_intent(filters, query, [])
        assert filters.keywords == [term, "李白"]
    filters = FinderFilters(game="王者荣耀", keywords=["钻石", "排位赛"])
    service.requirements.preserve_intent(filters, "钻石且能打排位赛", [])
    assert filters.keywords == ["钻石", "排位赛"]


@pytest.mark.parametrize("name", ["孙尚香全皮", "孙尚香满皮", "大小姐满皮"])
def test_skin_quantity_preference_cannot_replace_requested_full_hero_skins(name):
    """越多越好只能影响排序，不能靠无关皮肤数量代替指定英雄全皮或触发空条件分支。"""
    terms = [dict(game="王者荣耀", type="hero", canonical="孙尚香", alias="大小姐")]
    profile = [dict(uniqueId="23#0", title="英雄全皮", display="TABS", groups=[
        dict(title="英雄全皮", puid="pifu", type="RELATION_PROPERTY_MAX",
             options=[dict(title="孙尚香全皮", vuids="full-sun")])])]
    for preference in ("皮肤多", "皮肤数多", "皮肤数"):
        text = f"王者，{name}，皮肤越多越好，预算六千"
        filters = FinderFilters(game="王者荣耀", keywords=[name, preference])
        service.requirements.preserve_intent(filters, text, terms)
        optional = service.requirements.explicit_preferences(filters, text, terms)
        assert filters.keywords == ["必须:孙尚香全皮", "皮肤多"] and optional == ["皮肤多"]
        queries = service.native_filters._queries({}, filters, profile, terms, frozenset(optional))
        assert len(queries) == 1 and json.loads(queries[0].params["property"])[0]["v_uid"] == ["full-sun"]


def test_skin_ranking_does_not_invent_hard_constraints():
    """模糊排序不改变任选、最低数量和纯偏好，单皮肤先满足再按数量偏好排序。"""
    entries = [dict(game="王者荣耀", type="hero", canonical="李白", alias="李白")]
    for text, keywords in [("王者，李白全皮或者皮肤多都行", ["李白全皮", "皮肤多"]),
                           ("王者皮肤越多越好", ["皮肤多"]),
                           ("王者天鹅之梦，皮肤至少300个", ["天鹅之梦", "皮肤至少300个"])]:
        filters = FinderFilters(game="王者荣耀", keywords=keywords.copy())
        service.requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == keywords
    query = "王者要小乔天鹅之梦，最好是传说皮肤多的"
    filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦", "传说皮肤多"])
    service.requirements.preserve_intent(filters, query, [])
    assert filters.keywords == ["必须:天鹅之梦", "传说皮肤多"]
    assert service.requirements.explicit_preferences(filters, query, []) == ["传说皮肤多"]


def test_king_spoken_quality_count_requires_an_explicit_bound():
    """明确凑够、正好的品质皮肤数量转成原站范围，不把偏好、排除或裸数字作为硬门槛。"""
    for text, words, expected in [
        ("传说品质就能凑够四十二款", [], ["传说皮肤数至少42"]),
        ("无双品质皮肤正好有三件", ["无双皮肤数3"], ["无双皮肤数3到3"]),
        ("珍品传说皮肤刚好十二款", ["必须:珍品传说皮肤至少12", "白银"], ["必须:珍品传说皮肤数12到12", "白银"]),
        ("无双皮肤正好有 2 款", [], ["无双皮肤数2到2"]),
        ("最好传说正好有三件", [], []), ("不要无双正好有三件", [], []),
        ("无双有三件", ["无双皮肤数3"], ["无双皮肤数3"]),
        ("能凑够十款传说吗", [], []), ("无双正好三件左右", [], []),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=words)
        service.requirements.preserve_intent(filters, text, [])
        assert filters.keywords == expected


def test_king_rank_alias_and_old_account_count_preserve_real_limits():
    """段位还原成站点选项，场次说明中的老号不作为独立商品标签，明确号龄仍保留。"""
    filters = FinderFilters(game="王者荣耀", keywords=["必须:荣耀黄金", "夏洛特"])
    service.requirements.preserve_intent(filters, "黄金段位能玩夏洛特", [])
    assert filters.keywords == ["必须:黄金", "夏洛特"]
    for text, kept in [("老号打过九千把起", []), ("必须是老号，打过九千把起", ["必须:老号"]),
                       ("三年老号打过九千把起", ["老号"])]:
        filters = FinderFilters(game="王者荣耀", keywords=["老号", "总场次至少9000", "秩序白银"])
        service.requirements.preserve_intent(filters, text, [])
        assert filters.keywords == kept + ["总场次至少9000", "白银"]


def test_king_joint_full_hero_collections_require_both():
    """两个英雄都凑满皮时取交集，明确任选、无需同时凑齐时保留并集。"""
    filters = FinderFilters(game="王者荣耀", keywords=["关羽全皮", "马超全皮"])
    assert service.requirements.joint_requirements(filters, "这两个英雄都凑满皮肤")
    for text in ("两人任选一个凑满皮", "不要求都凑满皮", "都凑满皮最好"):
        assert not service.requirements.joint_requirements(filters, text)


def test_king_unavailable_second_identity_is_immutable_not_face_exclusion():
    """二次实名机会已用尽只约束实名，单独声明不接受刷脸时才保留人脸排除。"""
    for text in ("专门看二次实名已经不可用的", "二次实名机会已用完", "不能再二次实名"):
        result = FinderFilters(game="王者荣耀", exclude_keywords=["二次人脸"])
        service.requirements.preserve_intent(result, text, [])
        assert result.keywords == ["实名不可改"] and not result.exclude_keywords
    result = FinderFilters(game="王者荣耀", keywords=["二次实名"], exclude_keywords=["二次人脸"])
    service.requirements.preserve_intent(result, "二次实名不可用，不要刷脸", [])
    assert result.keywords == ["实名不可改"] and result.exclude_keywords == ["二次人脸"]
    for text in ("不要二次实名不可用的", "二次实名不可用也行", "最好二次实名不可用"):
        result = FinderFilters(game="王者荣耀")
        service.requirements.preserve_intent(result, text, [])
        assert not result.keywords


def test_king_all_skin_count_does_not_require_the_entire_collection():
    """全部皮肤数是数量门槛，独立表达整号收集时才追加全皮肤。"""
    for text in ("全部皮肤数不能低于五百", "全部皮肤总数至少500", "全皮肤数量至少500"):
        result = FinderFilters(game="王者荣耀", keywords=["皮肤至少500个", "全皮肤"])
        service.requirements.preserve_intent(result, text, [])
        assert result.keywords == ["皮肤至少500个"]
    result = FinderFilters(game="王者荣耀", keywords=["皮肤至少500个"])
    service.requirements.preserve_intent(result, "全部皮肤数至少500，还要全皮肤", [])
    assert "全皮肤" in result.keywords


def test_king_rank_climbing_context_leaves_only_the_rank_and_vip_filters():
    """上分用途与钻石段位并列贵族时只保留可查属性，明确上分标签仍保留。"""
    for term in ("钻石段位", "永恒钻石段位", "段位钻石"):
        result = FinderFilters(game="王者荣耀", keywords=["必须:上分", "必须:" + term, "必须:V4"])
        service.requirements.preserve_intent(result, "王者上分用，当前排位钻石还要贵族四级", [])
        assert result.keywords == ["必须:钻石", "必须:V4"]
    result = FinderFilters(game="王者荣耀", keywords=["上分", "钻石"])
    service.requirements.preserve_intent(result, "要带上分标签，钻石段位", [])
    assert result.keywords == ["上分", "钻石"]


@pytest.mark.parametrize("words,text", [
    (["人脸包赔", "艾琳"], "带人脸包赔而且英雄有艾琳，能满足这两个就可以"),
    (["孙尚香时之恋人", "刘备时之恋人"], "两件情侣皮，大小姐的时之恋人配刘备的时之恋人"),
    (["猪八戒全皮", "梦奇全皮"], "猪八戒跟梦奇，想找他们俩分别都满皮的"),
])
def test_king_joint_pair_needs_both_unless_optional(words, text):
    """两个条件一并满足时不能单项命中，保留选择、偏好及否定。"""
    filters = FinderFilters(game="王者荣耀", keywords=words)
    assert service.requirements.joint_requirements(filters, text)
    assert service.requirements.joint_requirements(filters, text + "，不要二次")
    for prefix in ("不要求", "最好", "任选一个就行，"):
        assert not service.requirements.joint_requirements(filters, prefix + text)


def test_king_used_identity_opportunity_has_only_one_scored_condition():
    """同义的二次实名状态只评分一次，不移除单独的人脸限制或丢掉必须标记。"""
    for phrase in ("二次实名不可用", "二次实名机会已用完", "不可再二次实名", "实名不可修改"):
        result = FinderFilters(game="王者荣耀", keywords=["必须:" + phrase, "不可二次实名", "李白"],
                               exclude_keywords=["二次人脸"])
        service.requirements.preserve_intent(result, "要李白，二次实名已经不可用，不要二次人脸", [])
        assert result.keywords == ["李白", "必须:实名不可改"]
        assert result.exclude_keywords == ["二次人脸"]
    result = FinderFilters(game="王者荣耀", keywords=["二次实名不可用"])
    service.requirements.preserve_intent(result, "专门看二次实名已经不可用的", [])
    assert result.keywords == ["实名不可改"]


def test_king_match_count_units_do_not_set_a_price():
    """局和把都按总场次上下限筛选，模型误填同数预算时仅保留独立报价。"""
    for phrase, model, expected in [
        ("总场次最多1200局", ["总场次最多1200局"], "总场次最多1200"),
        ("总场次1200把以内", [], "总场次最多1200"),
        ("总场次至少1200把", ["必须:总场次至少1200把"], "必须:总场次至少1200"),
        ("总场次500局到1200局", ["总场次500局到1200局"], "总场次500到1200"),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=model, price_max=1200)
        service.requirements.preserve_intent(filters, "王者，" + phrase, [])
        assert filters.keywords == [expected] and filters.price_max is None
    filters = FinderFilters(game="王者荣耀", price_max=1200, keywords=["总场次最多1200把"])
    service.requirements.preserve_intent(filters, "王者总场次最多1200把，预算1200元", [])
    assert filters.price_max == 1200 and filters.keywords == ["总场次最多1200"]


def test_king_short_skin_quality_and_match_count_map_to_separate_native_bounds():
    """皮、件与局的口语量词各归对应属性，多个精确件数都保留且不能转为起步价。"""
    filters = FinderFilters(game="王者荣耀", keywords=["必须:无双皮肤数恰好2", "传说皮正好5件", "总场次最多1200局"])
    service.requirements.preserve_intent(filters, "找王者，无双皮恰好2件，传说皮正好5件，总场次最多1200局", [])
    assert filters.keywords == ["必须:无双皮肤数2到2", "传说皮肤数5到5", "总场次最多1200"]
    profile = [dict(PROPERTIES[0], title=k, puid=k) for k in ("无双皮肤数", "传说皮肤数", "总场次")]
    queries = service.native_filters._queries({}, filters, profile, [])
    assert len(queries) == 1
    assert {row["p_uid"]: row["v_uid"] for row in json.loads(queries[0].params["property"])} == {
        "无双皮肤数": "2-2", "传说皮肤数": "5-5", "总场次": "-1200"}
    for text in ("总场次1200把", "总场次最多1200局左右", "最好总场次最多1200局",
                 "无双皮2件", "最好无双皮恰好2件", "不要无双皮恰好2件"):
        filters = FinderFilters(game="王者荣耀")
        service.requirements.preserve_intent(filters, text, [])
        assert not filters.keywords


def test_king_exact_vip_and_explicit_badge_or_rank_are_joint(website):
    """明确贵族等级加英雄国标或段位查交集，保留偏好、任选、范围和手动查询。"""
    data, calls = website
    data["filter"] = [
        dict(PROPERTIES[1], title="贵族等级", uniqueId="2#3", type="NORMAL_PROPERTY",
             options=[dict(title="V10", vuids="vip10"), dict(title="V8", vuids="vip8")]),
        dict(PROPERTIES[1], title="段位", uniqueId="17#0", type="NORMAL_PROPERTY",
             options=[dict(title="星耀", vuids="star")]),
        dict(PROPERTIES[2], title="国标", uniqueId="9#0", groups=[
            dict(title="大国标", type="RELATION_PROPERTY", options=[dict(title="大国标兰陵王", vuids="badge")])]),
    ]
    for text, words, expected in [
        ("兰陵王有大国标，V10的号，苹果微信", ["大国标兰陵王", "V10"], {"badge", "vip10"}),
        ("王者V8外加当前段位星耀", ["V8", "星耀"], {"vip8", "star"}),
        ("王者，贵族八级，段位星耀", ["贵族等级8", "星耀"], {"vip8", "star"}),
    ]:
        calls.clear()
        search(FinderFilters(game="王者荣耀", keywords=words), text=text, ai=True)
        assert len(calls) == 1
        assert {p["v_uid"][0] for p in json.loads(calls[0]["property"])} == expected
    for text, ai in [("V8或者段位星耀", True), ("V8外加当前段位星耀", False),
                     ("V8，最好段位星耀", True), ("V8以上，段位星耀", True),
                     ("V8或更高，段位星耀", True), ("V8，段位星耀不限", True),
                     ("V8到V10，段位星耀", True), ("贵族八级起，当前段位星耀", True),
                     ("王者，V8，星耀皮肤", True), ("看V8，没说段位", True)]:
        calls.clear()
        search(FinderFilters(game="王者荣耀", keywords=["V8", "星耀"]), text=text, ai=ai)
        assert len(calls) == 2


def test_king_multiple_counts_cannot_create_a_budget():
    """同一句有其他数量时，场次也不能作为模型猜出的预算。"""
    result = FinderFilters(game="王者荣耀", keywords=["总场次最多1200把", "无双皮肤数恰好2"], price_max=1200)
    service.requirements.preserve_intent(result, "总场次最多1200把，无双皮恰好2件", [])
    assert result.price_max is None and result.keywords == ["总场次最多1200", "无双皮肤数2到2"]


def test_king_plus_two_named_skins_means_both_except_choice_and_negation():
    """具名皮肤用“加上”连接时查询两款交集，单独的预算、否定和偏好不增加必选。"""
    filters = FinderFilters(game="王者荣耀", keywords=["瓷语鉴心", "影龙天霄"])
    assert service.requirements.joint_requirements(filters, "露娜的瓷语鉴心加上兰陵王的影龙天霄")
    for text in ["瓷语鉴心，最好加上影龙天霄", "瓷语鉴心，不加上影龙天霄",
                 "瓷语鉴心或影龙天霄", "瓷语鉴心、影龙天霄，加上预算5000"]:
        assert not service.requirements.joint_requirements(filters, text)


def test_king_explicit_current_rank_is_not_a_request_for_the_game_only():
    """显式指定当前段位为王者时选择段位选项，游戏名、最高段位和荣耀王者均不触发该选项。"""
    profile = [dict(PROPERTIES[1], title="段位", uniqueId="17#0", type="NORMAL_PROPERTY",
                    options=[dict(title="王者", vuids="king"), dict(title="荣耀王者", vuids="glory")])]
    result = FinderFilters(game="王者荣耀", keywords=["王者"])
    service.requirements.preserve_intent(result, "王者荣耀当前段位刚好是王者就行", [])
    queries = service.native_filters._queries({}, result, profile, [])
    assert json.loads(queries[0].params["property"])[0]["v_uid"] == ["king"]
    for text in ("王者段位钻石", "王者荣耀，最高段位是王者", "当前段位荣耀王者", "王者荣耀段位不限"):
        result = FinderFilters(game="王者荣耀", keywords=["王者"])
        service.requirements.preserve_intent(result, text, [])
        assert "段位王者" not in result.keywords


def test_king_skin_and_also_playable_hero_are_both_required():
    """一款皮肤和另一个明确要能用的英雄分别必选，偏好和任选不强制。"""
    result = FinderFilters(game="王者荣耀", keywords=["无尽征程", "金蝉"])
    text = "我要廉颇无尽征程那皮，英雄也得能用金蝉"
    assert service.requirements.joint_requirements(result, text)
    assert not service.requirements.joint_requirements(result, "最好" + text)


def test_king_two_decorations_or_star_styles_as_a_set_require_the_pair():
    """两张天幕和两款成套星元按交集查，否定、偏好和任选保留原义。"""
    for words, text in [(["天幕-龙腾四海", "天幕-凤鸣九霄"], "一块儿收，两张天幕分别是龙腾四海、凤鸣九霄"),
                        (["妲己樱桃雪顶", "蓝莓慕斯"], "双星元的，妲己樱桃雪顶和蓝莓慕斯要配成套")]:
        filters = FinderFilters(game="王者荣耀", keywords=words)
        assert service.requirements.joint_requirements(filters, text)
        for prefix in ("不要求", "任选", "最好"):
            assert not service.requirements.joint_requirements(filters, prefix + text)


def test_king_limited_qualifier_does_not_replace_a_named_skin():
    """内测限定紧挨具名皮肤是修饰语，单独要求两者或限定词另有用途时保持原条件。"""
    entries = [dict(game="王者荣耀", type="skin", hero="干将莫邪", canonical="胡桃夹子")]
    for text, keep in [("找王者内测限定干将莫邪胡桃夹子，苹果微信收", False),
                       ("我要胡桃夹子，另外还要内测限定", True), ("内测限定英雄艾琳，胡桃夹子", True)]:
        filters = FinderFilters(game="王者荣耀", keywords=["胡桃夹子", "内测限定"])
        service.requirements.preserve_intent(filters, text, entries)
        assert ("内测限定" in filters.keywords) == keep and "胡桃夹子" in filters.keywords


def test_king_explicit_spoken_interval_and_exact_count_keep_their_bounds():
    """口语间隔与套数不妨碍提取上下界，保留否定、偏好、反向范围和另外的预算。"""
    for text, keyword, value in [
        ("传说皮从9套到16套给我框个范围，王者大概看看，预算1800封顶", "传说皮肤数下限9到16", "传说皮肤数9到16"),
        ("王者珍品传说皮肤数我想看恰好五个的，有号没", "珍品传说皮肤数恰好5", "珍品传说皮肤数5到5"),
        ("无双皮数量要在2至7件之间", "必须:无双皮肤数下限2至上限7", "必须:无双皮肤数2到7"),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=[keyword], price_max=1800)
        service.requirements.preserve_intent(filters, text, [])
        assert filters.keywords == [value] and filters.price_max == 1800
    for text in ["传说皮从16到9套", "传说皮从9套到16套左右", "最好传说皮从9套到16套",
                 "不要传说皮从9套到16套", "传说皮从9套到16套或者18套", "传说皮恰好有五个以上"]:
        filters = FinderFilters(game="王者荣耀")
        service.requirements.preserve_intent(filters, text, [])
        assert not filters.keywords


def test_king_named_skins_separate_playstyle_and_attached_quality_from_other_requests():
    """具名皮肤前的职业本命与归属提示不单独筛选，明确另要、否定及偏好保留原义。"""
    entries = [dict(game="王者荣耀", type="skin", canonical=name, hero=h)
               for name, h in [("寒羽凝歌", "公孙离"), ("幻海之心", "武则天"), ("时雨天司", "诸葛亮"),
                               ("安琪拉追逃游戏", "安琪拉")]]
    entries.append(dict(game="王者荣耀", type="hero", canonical="公孙离", alias="阿离"))
    for text, names, modifier in [
        ("寒羽凝歌那套阿离的星传说号里，要再有女帝的幻海之心", ["寒羽凝歌", "幻海之心"], "星传说"),
        ("法师本命，王者要诸葛亮时雨天司、安琪拉追逃游戏都带上", ["时雨天司", "安琪拉追逃游戏"], "本命"),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=[modifier, *names])
        service.requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == names
        assert service.requirements.joint_requirements(filters, text)
        assert not service.requirements.joint_requirements(filters, "最好" + text)
    for text in ["寒羽凝歌，另外再来一款星传说", "要本命标签，寒羽凝歌", "寒羽凝歌那套小乔的星传说"]:
        filters = FinderFilters(game="王者荣耀", keywords=["寒羽凝歌", "星传说", "本命"])
        service.requirements.preserve_intent(filters, text, entries)
        assert len(filters.keywords) == 3


def test_king_collecting_a_pair_checks_each_skin_except_negated_requests():
    """凑齐两件、另一个要求表示二者同时满足，任选、偏好、否定均不触发。"""
    filters = FinderFilters(game="王者荣耀", keywords=["剑破天穹", "战争骑士"])
    for text in ("剑破天穹和战争骑士，凑齐这俩皮", "这两款得凑齐", "凑齐这两个皮肤", "剑破天穹，另一个要求是战争骑士"):
        assert service.requirements.joint_requirements(filters, text)
        for prefix in ("不要求", "最好", "任选"):
            assert not service.requirements.joint_requirements(filters, prefix + text)


def test_king_collect_all_for_two_heroes_uses_both_catalog_filters():
    """两位英雄皮肤集满要同时满足，任选、否定和只想收集一位均不收紧。"""
    filters = FinderFilters(game="王者荣耀", keywords=["女娲全皮", "杨玉环全皮"])
    for request in ("两位法师的皮肤集满，女娲加杨玉环", "女娲和杨玉环这两个英雄收齐皮肤"):
        assert service.requirements.joint_requirements(filters, request)
        for word in ("不要求", "最好", "任选"):
            assert not service.requirements.joint_requirements(filters, word + request)
    assert not service.requirements.joint_requirements(filters, "女娲和杨玉环里有一个收齐皮肤就行")


def test_king_exact_quality_count_after_pause_is_not_a_minimum():
    """限定品质后停顿再报套数仍为精确值，不能借用其他条件或区间的数量。"""
    for text, word in [("只算珍品传说，正好四套", "珍品传说皮肤数正好4"),
                       ("只看珍品传说皮肤数, 恰好4件", "珍品传说皮肤数4")]:
        filters = FinderFilters(game="王者荣耀", keywords=[word], price_max=1600)
        service.requirements.preserve_intent(filters, text + "，预算1600", [])
        assert filters.keywords == ["珍品传说皮肤数4到4"] and filters.price_max == 1600
    for text in ("珍品传说，正好四套以上", "珍品传说，最好正好四套", "珍品传说，正好四套到六套",
                 "珍品传说，正好四千块", "珍品传说，其他皮肤正好四套"):
        filters = FinderFilters(game="王者荣耀")
        service.requirements.preserve_intent(filters, text, [])
        assert not filters.keywords


def test_king_exact_farm_level_uses_equal_bounds_only_when_explicit():
    """只有明确恰好的农场等级交给原站等值查询，排除偏好、范围与预算。"""
    for phrase, model in [("农场恰好15级的号", "农场等级15级"), ("农场等级，正好十五级", "农场正好15"),
                          ("农场等级刚好是15级", "农场等级至少15")]:
        filters = FinderFilters(game="王者荣耀", keywords=["必须:" + model], price_max=1500)
        service.requirements.preserve_intent(filters, "王者，" + phrase + "，1500以内", [])
        assert filters.keywords == ["必须:农场等级15到15"] and filters.price_max == 1500
        prop = dict(PROPERTIES[0], title="农场等级", puid="farm")
        assert service.native_filters._attribute(filters.keywords[0], [prop], filters.game, [])["v_uid"] == "15-15"
    for phrase in ("农场15级", "农场恰好15级左右", "农场正好15级以上", "农场刚好15级到18级",
                   "农场正好15级以下", "最好农场恰好15级", "不要农场恰好15级", "不用农场恰好15级", "农场，正好1500元"):
        filters = FinderFilters(game="王者荣耀")
        service.requirements.preserve_intent(filters, phrase, [])
        assert not filters.keywords


@pytest.mark.parametrize("first,second,query", [
    ("花见巫女", "虞姬夏日便利店", "要两个射手的皮，伽罗花见巫女和虞姬夏日便利店凑齐，预算4300以内"),
    ("冰刃幻境", "凤求凰", "镜冰刃幻境跟李白凤求凰都解锁的，留意看看"),
    ("电玩·雷克斯", "街头旋风", "我要澜电玩雷克斯，另一个想法是带裴擒虎街头旋风，一起筛"),
])
def test_king_catalog_skin_pair_is_required_only_when_both_named(first, second, query):
    """收齐或同时筛两款具名皮肤时原站查交集，不能把推荐或任选当成两项必备。"""
    terms = [dict(game="王者荣耀", type="skin", alias=w, canonical=w) for w in (first, second)]
    filters = FinderFilters(game="王者荣耀", keywords=[first, second])
    service.requirements.preserve_intent(filters, query, terms)
    assert filters.keywords == ["必须:" + first, "必须:" + second]
    for text in ("不用" + query, "最好" + query, "任选一个，" + query, query.replace(second, "别的皮肤"),
                 f"{first}或者{second}一起筛", f"{first}跟{second}，预算凑齐4300元"):
        filters = FinderFilters(game="王者荣耀", keywords=[first, second])
        service.requirements.preserve_intent(filters, text, terms)
        assert filters.keywords == [first, second]


def test_named_star_does_not_use_generic_category_or_its_owner_as_alternatives():
    """点名星元时不允许仅有英雄或其他星元的账号入选，另行要求英雄和任选时保留条件。"""
    entries = [dict(game="王者荣耀", type="item", canonical=n, alias=a)
               for n, v in [("百里守约百相护心", "百相护心"), ("孙尚香魔法恋语", "魔法恋语")]
               for a in [n, "星元-" + n, v]]
    entries += [dict(game="王者荣耀", type="hero", alias="守约", canonical="百里守约"),
                dict(game="王者荣耀", type="hero", alias="大小姐", canonical="孙尚香")]
    for text, keywords, expected in [
        ("王者荣耀想收个星元，大小姐的魔法恋语", ["星元", "孙尚香魔法恋语"], ["孙尚香魔法恋语"]),
        ("安Q找守约带百相护心这套星元的", ["百里守约", "百里守约百相护心", "星元"], ["百里守约百相护心"]),
        ("要守约的百相护心星元", ["必须:星元", "守约", "百相护心"], ["必须:百相护心"]),
        ("安Q要能玩守约，还要百相护心星元", ["必须:百里守约", "百相护心"], ["必须:百里守约", "百相护心"]),
        ("有星元或魔法恋语就行", ["星元", "魔法恋语"], ["星元", "魔法恋语"]),
        ("百相护心，还得另带星元", ["星元", "百相护心"], ["星元", "百相护心"]),
        ("先找有星元的号", ["星元"], ["星元"]),
    ]:
        filters = FinderFilters(game="王者荣耀", keywords=keywords)
        service.requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == expected, text


def test_king_spoken_vip_shortcut_requires_current_rank_but_not_an_amount():
    """贵十和具体段位同时筛，贵十元、可选段位及贵族区间不作为精确等级。"""
    for vip, rank, text in [("V10", "铂金", "贵十的有哪几个目前在白金段？就是铂金那个段位，最高5200块"),
                            ("贵族等级8", "星耀", "贵八的号，当前段位星耀")]:
        filters = FinderFilters(game="王者荣耀", keywords=[vip, rank])
        assert service.requirements.joint_requirements(filters, text)
    filters = FinderFilters(game="王者荣耀", keywords=["V10", "星耀"])
    for text in ("贵十或者段位星耀", "贵十的，最好段位星耀", "贵十以上，段位星耀",
                 "贵十元也行，星耀段位", "贵十块的星耀段位", "贵十万的号，星耀段位"):
        assert not service.requirements.joint_requirements(filters, text)


@pytest.mark.parametrize("a,b,text", [
    ("糖果风暴", "仙境爱丽丝", "中路双皮，安琪拉糖果风暴外加妲己仙境爱丽丝，4700元是上限"),
    ("撼地雄心", "钟馗神迹守卫", "想找俩战令限定，廉颇撼地雄心还有钟馗神迹守卫在一块的"),
])
def test_king_two_catalog_skins_together_only_when_explicit(a, b, text):
    """具体两款外加或在一块时都需要，保留任选与单独加预算的含义。"""
    entries = [dict(game="王者荣耀", type="skin", canonical=name, alias=name, hero=hero)
               for name, hero in zip((a, b), ("安琪拉", "妲己") if a == "糖果风暴" else ("廉颇", "钟馗"))]
    filters = FinderFilters(game="王者荣耀", keywords=[a, b])
    service.requirements.preserve_intent(filters, text, entries)
    assert filters.keywords == ["必须:" + a, "必须:" + b]
    for other in ("最好" + text, "不要求" + text, "任选其一，" + text, "排除" + text,
                  f"{a}外加预算1000块，可以挑{b}吗", f"{a}和{b}在一块的也行"):
        filters = FinderFilters(game="王者荣耀", keywords=[a, b])
        service.requirements.preserve_intent(filters, other, entries)
        assert filters.keywords == [a, b]


def test_king_parallel_skin_ownership_does_not_add_hero_availability():
    """两句英雄要有指定皮肤只查两款皮肤，错配归属或另要英雄不擅自删条件。"""
    pairs = [("伽罗", "月影弦鸣"), ("鲁班七号", "福禄兄弟")]
    entries = [dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h, _ in pairs]
    entries.extend(dict(game="王者荣耀", type="skin", canonical=s, alias=s, hero=h, name=s) for h, s in pairs)
    words = ["伽罗", "月影弦鸣", "鲁班七号", "福禄兄弟"]
    text = "王者，伽罗要有月影弦鸣，鲁班七号要有福禄兄弟，只找苹果微信，预算不超过2800元"
    for model in (words, ["月影弦鸣", "福禄兄弟"], ["必须:" + word for word in words]):
        filters = FinderFilters(game="王者荣耀", keywords=model.copy())
        service.requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == ["必须:月影弦鸣", "必须:福禄兄弟"]
    for raw in (words, ["必须:" + word for word in words]):
        filters = FinderFilters(game="王者荣耀", keywords=raw)
        service.requirements.preserve_intent(filters, "伽罗的月影弦鸣、鲁班七号福禄兄弟，两件都想入手", entries)
        assert filters.keywords == ["必须:月影弦鸣", "必须:福禄兄弟"]
    for query in ("最好" + text, "不要求" + text, "任选一个，" + text,
                  "伽罗要有福禄兄弟，鲁班七号要有月影弦鸣"):
        filters = FinderFilters(game="王者荣耀", keywords=words.copy())
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == words
    filters = FinderFilters(game="王者荣耀", keywords=words.copy())
    service.requirements.preserve_intent(filters, text + "，英雄伽罗也必须有", entries)
    assert "必须:伽罗" in filters.keywords
    for suffix in ("", "，英雄也要解锁"):
        filters = FinderFilters(game="王者荣耀", keywords=words.copy())
        service.requirements.preserve_intent(filters, "伽罗要月影弦鸣，鲁班七号得有福禄兄弟" + suffix, entries)
        assert ("伽罗" in filters.keywords) == bool(suffix)
        assert "必须:月影弦鸣" in filters.keywords and "必须:福禄兄弟" in filters.keywords
    for suffix in ("，这两个英雄也得能玩", "，两个英雄都要解锁"):
        filters = FinderFilters(game="王者荣耀", keywords=["必须:" + word for word in words])
        service.requirements.preserve_intent(filters, text + suffix, entries)
        assert filters.keywords == ["必须:" + word for word in words]


def test_king_pair_of_full_sets_must_not_fall_back_to_one_set():
    """两套搭上属于同时收齐，保留可选和预算语境。"""
    filters = FinderFilters(game="王者荣耀", keywords=["五五朋友节全套", "冰雪之歌全套"])
    text = "我要五五朋友节全套搭上冰雪之歌全套，1800元是上限"
    assert service.requirements.joint_requirements(filters, text)
    for request in ("不要求" + text, "任选" + text, "最好" + text, "五五朋友节全套和冰雪之歌全套，搭上预算1800元"):
        assert not service.requirements.joint_requirements(filters, request)


@pytest.mark.parametrize("text,words,expected", [
    ("收双小国标，小乔跟蔡文姬各有一个", ["小乔小国标", "蔡文姬的小国标"], ["小国标小乔", "小国标蔡文姬"]),
    ("收小乔大国标+她的天鹅之梦", ["小乔大国标", "天鹅之梦"], ["大国标小乔", "天鹅之梦"]),
    ("王者小乔的小国标，再配她那套天鹅之梦", ["小国标小乔", "天鹅之梦"], ["小国标小乔", "天鹅之梦"]),
    ("买个王者上分，大国标小乔要有，她自己的天鹅之梦皮肤也得带着，别超过3000",
     ["上分", "必须:大国标小乔", "天鹅之梦"], ["大国标小乔", "天鹅之梦"]),
    ("王者，大国标小乔和小国标蔡文姬都带", ["大国标小乔", "小国标蔡文姬"], ["大国标小乔", "小国标蔡文姬"]),
])
def test_king_badge_pairs_share_one_native_query(website, text, words, expected):
    """大小国标与英雄绑定，点名另一国标或皮肤时一个请求必须覆盖两项。"""
    data, calls = website
    entries = TERMS + [dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("小乔", "蔡文姬")]
    data["filter"] = PROPERTIES + [dict(PROPERTIES[2], title="国标", uniqueId="9#0", groups=[
        dict(title=kind, type="RELATION_PROPERTY",
             options=[dict(title=kind + h, vuids=kind + h) for h in ("小乔", "蔡文姬")])
        for kind in ("大国标", "小国标")])]
    filters = FinderFilters(game="王者荣耀", keywords=words)
    service.requirements.preserve_intent(filters, text, entries)
    assert [word.removeprefix("必须:") for word in filters.keywords] == expected
    search(filters, ai=True, text=text)
    assert len(calls) == 1
    assert {v for p in json.loads(calls[0]["property"]) for v in p["v_uid"]} == {
        "pifu-a" if name == "天鹅之梦" else name for name in expected}


def test_king_badge_pair_does_not_override_optional_terms_or_bind_unknown_heroes():
    """不强制两个备选项，不用加预算或错误的国标类型推断组合，不改动排除词。"""
    filters = FinderFilters(game="王者荣耀", keywords=["小国标小乔", "天鹅之梦"])
    for text in ("小乔小国标+天鹅之梦任选一个", "小乔小国标，最好再配天鹅之梦", "小乔小国标，不要再配天鹅之梦",
                 "小乔小国标，另加预算再考虑天鹅之梦", "小乔大国标+她天鹅之梦", "小乔小国标+天鹅之梦有一个就行"):
        assert not service.requirements.joint_requirements(filters, text)
    filters = FinderFilters(game="王者荣耀", keywords=["小国标小乔", "小国标蔡文姬"])
    for text in ("双小国标，小乔和蔡文姬可有可无", "双小国标，小乔和李白", "小乔和蔡文姬只要一个有小国标"):
        assert not service.requirements.joint_requirements(filters, text)
    entries = [dict(game="王者荣耀", type="hero", canonical="孙悟空", alias="猴子")]
    filters = FinderFilters(game="王者荣耀", keywords=["必须:猴子大国标", "不明小国标"], exclude_keywords=["天鹅之梦"])
    service.requirements.preserve_intent(filters, "猴子大国标，不要天鹅之梦", entries)
    assert filters.keywords == ["必须:大国标孙悟空", "不明小国标"] and filters.exclude_keywords == ["天鹅之梦"]


@pytest.mark.parametrize("context,phrase", [
    ("", "小乔天鹅之梦加大乔的白蛇"), ("", "小乔天鹅之梦＋大乔白蛇"),
    ("", "小乔天鹅之梦还有大乔白蛇"), ("", "小乔天鹅之梦，另要大乔白蛇，俩人各一件"),
    ("", "小乔天鹅之梦再加大乔白蛇"), ("", "一次收齐小乔的天鹅之梦、大乔的白蛇"),
    ("", "小乔天鹅之梦和大乔白蛇，两个角色分别得有这皮"), ("", "小乔天鹅之梦和大乔白蛇齐的呢"),
    ("", "小乔天鹅之梦、大乔白蛇都齐"), ("中单", "中单法师想两套轮着玩，小乔天鹅之梦和大乔白蛇"),
    ("打野", "打野双皮小乔天鹅之梦和大乔白蛇"), ("发育路", "发育路的，小乔天鹅之梦和大乔白蛇同时带"),
])
def test_king_named_skin_pairs_use_spoken_connectors_and_lane_context(context, phrase):
    """明确并列、分别有、两套轮着玩都应查交集，分路描述不当作第三个条件。"""
    entries = TERMS + [dict(game="王者荣耀", type="skin", hero="大乔", alias="白蛇", canonical="白蛇")]
    words = ["天鹅之梦", "白蛇"]
    filters = FinderFilters(game="王者荣耀", keywords=([context] if context else []) + words)
    service.requirements.preserve_intent(filters, phrase, entries)
    assert filters.keywords == ["必须:天鹅之梦", "必须:白蛇"]
    for prefix in ("不用", "最好", "任选一个，", "排除", "二选一，"):
        filters = FinderFilters(game="王者荣耀", keywords=words)
        service.requirements.preserve_intent(filters, prefix + phrase, entries)
        assert filters.keywords == words


def test_king_named_skin_pair_keeps_owner_for_shared_skin_names():
    """同名皮肤可用已知英雄别称确认归属，换英雄、预算和备选表达不收紧。"""
    entries = TERMS + [dict(game="王者荣耀", type="hero", alias="香香", canonical="孙尚香"),
                       dict(game="王者荣耀", type="skin", hero="孙尚香", name="末日机甲",
                            alias="孙尚香末日机甲", canonical="孙尚香末日机甲")]
    words = ["孙尚香末日机甲", "天鹅之梦"]
    for query, both in [("香香末日机甲配小乔天鹅之梦", True), ("吕布末日机甲配小乔天鹅之梦", False),
                        ("孙尚香末日机甲外加预算500，再考虑小乔天鹅之梦", False),
                        ("孙尚香末日机甲+小乔天鹅之梦有一个就行", False)]:
        filters = FinderFilters(game="王者荣耀", keywords=words)
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == (["必须:" + w for w in words] if both else words)


def test_king_star_pair_binds_resolved_hero_aliases_to_their_own_styles():
    """两位英雄的星元明确加在同号时取交集，错配或任选不收紧。"""
    words = ["公孙离白玉梦影", "孙尚香时之羁绊"]
    entries = [dict(game="王者荣耀", type="item", alias="星元-" + w, canonical=w) for w in words]
    entries += [dict(game="王者荣耀", type="hero", alias=a, canonical=h)
                for a, h in (("阿离", "公孙离"), ("大小姐", "孙尚香"))]
    for query, both in [("阿离星元白玉梦影加大小姐星元时之羁绊", True),
                        ("阿离有白玉梦影、孙尚香有时之羁绊，都是星元，凑一个号", True),
                        ("阿离星元白玉梦影加大小姐星元时之羁绊任选", False),
                        ("大小姐星元白玉梦影加阿离星元时之羁绊", False)]:
        filters = FinderFilters(game="王者荣耀", keywords=words)
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == (["必须:" + w for w in words] if both else words)


def test_king_rank_climbing_and_pair_category_never_replace_concrete_requirements():
    """上分用途与已点名两套的双星传说不新增筛选条件，独立标签和额外数量保留。"""
    for name in ("人脸包赔", "珍品传说皮肤数至少7", "天鹅之梦"):
        filters = FinderFilters(game="王者荣耀", keywords=["上分", name])
        service.requirements.preserve_intent(filters, "买个王者上分，想要" + name, TERMS)
        assert filters.keywords == [name]
    filters = FinderFilters(game="王者荣耀", keywords=["必须:上分", "必须:铂金", "必须:金蝉"])
    service.requirements.preserve_intent(filters, "买个王者上分，现在排位要铂金，还能选金蝉", TERMS)
    assert filters.keywords == ["必须:铂金", "必须:金蝉"]
    filters = FinderFilters(game="王者荣耀", keywords=["上分", "天鹅之梦"])
    service.requirements.preserve_intent(filters, "买个王者上分标签的号，还得有天鹅之梦", TERMS)
    assert filters.keywords == ["上分", "天鹅之梦"]
    entries = [dict(game="王者荣耀", type="skin", hero=h, alias=s, canonical=s)
               for h, s in (("刘备", "时之羁绊"), ("虞姬", "无限倾慕"))]
    words = ["星传说至少2个", "时之羁绊", "无限倾慕"]
    for prefix in ("双星传说，", "另要星传说至少2个，"):
        actual = service.requirements._catalog_conditions(words, entries, prefix + "刘备时之羁绊和虞姬无限倾慕在同一个号")
        assert actual == ([] if prefix.startswith("双") else words[:1]) + ["必须:时之羁绊", "必须:无限倾慕"]


def test_king_catalog_owner_and_category_are_not_single_skin_alternatives():
    """分类和使用场景修饰指定皮肤时只有皮肤可命中，另要、偏好和错配不删条件。"""
    entries = [dict(game="王者荣耀", type="skin", canonical="寅虎·焰心", hero="鲁班七号", name="寅虎·焰心"),
               dict(game="王者荣耀", type="hero", canonical="鲁班七号", alias="鲁班")]
    for query, modifier in [("稀有皮的星传说，鲁班七号寅虎焰心", "星传说"),
                            ("鲁班的寅虎焰心，就那套星传说", "星传说"),
                            ("鲁班七号的寅虎焰心星传说", "星传说"),
                            ("联名限定里想拿鲁班七号的寅虎焰心", "联名限定"),
                            ("想整件战令皮，鲁班七号的寅虎焰心", "战令"),
                            ("鲁班的寅虎焰心给我选一份，战令限定这边的", "战令限定"),
                            ("我是玩鲁班七号的，皮肤就挑寅虎焰心", "鲁班七号"),
                            ("买号用鲁班七号，带着寅虎焰心那套的", "鲁班七号"),
                            ("边路要玩鲁班七号，他的寅虎焰心在就行", "鲁班七号")]:
        filters = FinderFilters(game="王者荣耀", keywords=[modifier, "寅虎·焰心"])
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == ["寅虎·焰心"], query
    for query, modifier in [("鲁班的寅虎焰心，另外还要星传说", "星传说"),
                            ("星传说，小乔寅虎焰心", "星传说"),
                            ("最好星传说，鲁班寅虎焰心", "星传说"),
                            ("鲁班需要解锁，寅虎焰心也得有", "鲁班七号"),
                            ("还要战令限定，鲁班寅虎焰心", "战令限定")]:
        filters = FinderFilters(game="王者荣耀", keywords=[modifier, "寅虎·焰心"])
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == [modifier, "寅虎·焰心"]


def test_king_shared_style_requires_exactly_one_named_owner():
    """同名皮肤只有原话明确关联唯一归属时才补全，保留必须、排除及任选语义。"""
    entries = [dict(game="王者荣耀", type="skin", hero=h, name="超时空战士", canonical=h + "超时空战士")
               for h in ("钟无艳", "狄仁杰")]
    for text, word in [("想拿钟无艳的超时空战士", "钟无艳超时空战士"), ("超时空战士", "超时空战士"),
                       ("狄仁杰超时空战士或钟无艳的超时空战士", "超时空战士"), ("不要狄仁杰超时空战士", "超时空战士")]:
        filters = FinderFilters(game="王者荣耀", keywords=["必须:超时空战士"])
        service.requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == ["必须:" + word]


def test_king_badge_supplies_owner_only_for_directly_linked_shared_skin():
    """国标后紧接同英雄选皮时还原同名款。另一英雄、无关描述、任选和否定不得借用归属。"""
    entries = [dict(game="王者荣耀", type="skin", hero=h, name="超时空战士", canonical=h + "超时空战士")
               for h in ("钟无艳", "狄仁杰")]
    entries += [dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("钟无艳", "狄仁杰")]
    for text, badge, owner in [
        ("王者荣耀收狄仁杰有大国标的，再选带超时空战士的", "大国标狄仁杰", "狄仁杰"),
        ("小国标钟无艳，然后筛出有她的超时空战士的", "钟无艳小国标", "钟无艳"),
        ("狄仁杰有大国标的，再选带钟无艳的超时空战士的", "大国标狄仁杰", "钟无艳"),
        ("狄仁杰有大国标的，再选带超时空战士的也行", "大国标狄仁杰", ""),
        ("狄仁杰有小国标的，再选带超时空战士的", "大国标狄仁杰", ""),
        ("狄仁杰有大国标的，不用再选带超时空战士的", "大国标狄仁杰", ""),
        ("狄仁杰有大国标的，其他英雄想要超时空战士", "大国标狄仁杰", ""),
    ]:
        for prefix in ("", "必须:"):
            result = FinderFilters(game="王者荣耀", keywords=[prefix + "超时空战士", badge])
            service.requirements.preserve_intent(result, text, entries)
            assert result.keywords[0] == prefix + owner + "超时空战士"
            assert service.requirements.joint_requirements(result, text) == bool(owner and owner in badge)


def test_king_explicit_hero_and_skin_pair_without_optional_fallbacks():
    """点名两个稀有英雄和一起收的两款皮肤取交集，优先和任选不收紧。"""
    entries = TERMS + [dict(game="王者荣耀", type="skin", canonical="白蛇", alias="白蛇", hero="大乔")]
    entries += [dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("嬴政", "橘右京")]
    for words, query in [(["嬴政", "橘右京"], "稀有英雄想要嬴政带橘右京"),
                         (["天鹅之梦", "白蛇"], "小乔天鹅之梦跟大乔白蛇，俩辅助的战令皮我给一起收了")]:
        for prefix in ("", "优先", "任选", "不需要"):
            filters = FinderFilters(game="王者荣耀", keywords=words)
            service.requirements.preserve_intent(filters, prefix + query, entries)
            assert filters.keywords == (words if prefix else ["必须:" + w for w in words])
    filters = FinderFilters(game="王者荣耀", keywords=["英雄多", "嬴政"])
    service.requirements.preserve_intent(filters, "英雄挺多，我只需要稀有英雄里的嬴政有解锁", entries)
    assert filters.keywords == ["嬴政"]


def test_king_two_named_collections_and_effects_require_both_identifiable_items():
    """双满皮、两张天幕和天幕配小兵都要同时命中，不擅自绑定备选或未提及的款式。"""
    entries = [dict(game="王者荣耀", type="hero", canonical=h, alias=a) for h, a in
               [("王昭君", "昭君"), ("小乔", "小乔")]]
    for text, words in [("双满皮 昭君和小乔", ["王昭君全皮", "小乔全皮"]),
                        ("天幕，墨上江山一张、狸尾假日一张，凑在一起", ["天幕-墨上江山", "天幕-狸尾假日"]),
                        ("天幕一梦云烟 小兵狼来了 一起收", ["一梦云烟天幕", "小兵狼来了"])]:
        for prefix in ("", "不用", "最好", "任选一个，"):
            filters = FinderFilters(game="王者荣耀", keywords=words)
            request = prefix + text
            service.requirements.preserve_intent(filters, request, entries)
            joined = (all(w.startswith("必须:") for w in filters.keywords)
                      or service.requirements.joint_requirements(filters, request))
            assert joined == (not prefix), request
    for text, expected in [("英雄昭君+小乔全开没", ["必须:王昭君", "必须:小乔"]),
                           ("英雄昭君+小乔全皮开没", ["王昭君全皮", "小乔全皮"])]:
        filters = FinderFilters(game="王者荣耀", keywords=["王昭君全皮", "小乔全皮"])
        service.requirements.preserve_intent(filters, text, entries)
        assert filters.keywords == expected
    filters = FinderFilters(game="王者荣耀", keywords=["王昭君全皮", "小乔全皮", "本命"])
    service.requirements.preserve_intent(filters, "王昭君所有皮肤齐，小乔全皮也集齐的，两个本命", entries)
    assert filters.keywords == ["必须:王昭君全皮", "必须:小乔全皮"]
    filters = FinderFilters(game="王者荣耀", keywords=["上分", "小乔", "天鹅之梦"])
    service.requirements.preserve_intent(filters, "买个王者上分，边路要玩小乔，她的天鹅之梦在就行", entries + TERMS)
    assert filters.keywords == ["天鹅之梦"]


@pytest.mark.parametrize("words,request_text", [
    (["人脸包赔", "钻石"], "保证人脸包赔，当前排位又在钻石的给我推俩"),
    (["铂金", "必须:人脸包赔"], "支持人脸包赔，段位现在也在尊贵铂金"),
    (["大国标甄姬", "武则天"], "先看大国标甄姬，再把有武则天这个英雄的挑出来"),
    (["必须:武则天", "小国标甄姬"], "先找甄姬的小国标，然后从中筛出解锁了武则天的号"),
    (["终焉的奏鸣", "杀手不太冷"], "伽罗终焉的奏鸣、孙尚香杀手不太冷，两件都想入手"),
    (["杀手不太冷", "终焉的奏鸣"], "伽罗的终焉的奏鸣和孙尚香的杀手不太冷，两款皮都想收"),
    (["海之征途", "冥王哈迪斯"], "想收孙策的海之征途，也得拿得到铠的冥王哈迪斯"),
    (["海之征途", "冥王哈迪斯"], "孙策海之征途也要拿到铠的冥王哈迪斯"),
    (["超能救援", "虎啸剑宗"], "来个猪八戒有超能救援，另外刘邦要有虎啸剑宗"),
    (["必须:超能救援", "虎啸剑宗"], "猪八戒带超能救援，刘邦得带虎啸剑宗"),
    (["女儿国国王", "妲己线条小狗"], "甄姬女儿国国王和妲己线条小狗两件联名限定凑一起"),
    (["女儿国国王", "妲己线条小狗"], "甄姬女儿国国王跟妲己线条小狗，这两款皮肤凑到一块儿"),
])
def test_king_refine_and_collect_pairs_never_issue_partial_requests(website, words, request_text):
    """再次筛选和成对收集都只查交集，保留模型标注的必选项，零结果也不发单条件查询。"""
    data, calls = website
    assets = [("伽罗", "终焉的奏鸣"), ("孙尚香", "杀手不太冷"), ("孙策", "海之征途"), ("铠", "冥王哈迪斯"),
              ("猪八戒", "超能救援"), ("刘邦", "虎啸剑宗"), ("甄姬", "女儿国国王"), ("妲己", "妲己线条小狗")]
    entries = [dict(game="王者荣耀", type="skin", hero=h, alias=s, canonical=s) for h, s in assets]
    entries.extend(dict(game="王者荣耀", type="hero", alias=h, canonical=h) for h, s in assets)
    data["filter"] = [dict(PROPERTIES[1], title="人脸包赔", uniqueId="6#31", options=[dict(title="支持", vuids="脸")]),
                      dict(PROPERTIES[1], title="段位", uniqueId="7#0",
                           options=[dict(title=w, vuids=w) for w in ("钻石", "铂金")]),
                      dict(PROPERTIES[2], groups=[dict(title="目录", type="RELATION_PROPERTY",
                           options=[dict(title=w, vuids=w) for w in
                                    ["大国标甄姬", "小国标甄姬", "武则天", *(s for h, s in assets)]])])]
    filters = FinderFilters(game="王者荣耀", keywords=words)
    service.requirements.preserve_intent(filters, request_text, entries)
    search(filters, text=request_text, ai=True)
    assert len(calls) == 1
    assert {v for p in json.loads(calls[0]["property"]) for v in p["v_uid"]} == {
        w.removeprefix("必须:").replace("人脸包赔", "脸") for w in words}


def test_king_refinements_respect_negation_choice_rank_and_skin_owner():
    """偏好、否定、备选和不同归属不能被二次筛选或想收两件的口语误收紧。"""
    entries = TERMS + [dict(game="王者荣耀", type="skin", canonical="白蛇", hero="大乔")]
    entries.extend(dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("小乔", "大乔", "甄姬"))
    for words, query in [
        (["人脸包赔", "钻石"], "支持人脸包赔，当前排位又在钻石"),
        (["小国标甄姬", "小乔"], "先看小国标甄姬，再把有小乔这个英雄的挑出来"),
        (["天鹅之梦", "白蛇"], "小乔天鹅之梦跟大乔白蛇两件都想入手"),
        (["天鹅之梦", "白蛇"], "小乔天鹅之梦，也得拿得到大乔的白蛇"),
        (["天鹅之梦", "白蛇"], "小乔有天鹅之梦，另外大乔要有白蛇"),
        (["天鹅之梦", "白蛇"], "小乔天鹅之梦、大乔白蛇两件限定凑一起"),
    ]:
        for prefix in ("最好", "不用", "任选一个，", "不要", "不要求", "优先"):
            filters = FinderFilters(game="王者荣耀", keywords=words)
            service.requirements.preserve_intent(filters, prefix + query, entries)
            assert filters.keywords == words
            assert not service.requirements.joint_requirements(filters, prefix + query), prefix + query
    for query in ("小乔天鹅之梦，也得拿得到甄姬的白蛇", "小乔有白蛇，另外大乔要有天鹅之梦",
                  "甄姬天鹅之梦，也得拿到大乔的白蛇", "甄姬的天鹅之梦和大乔白蛇两件都想入手",
                  "小乔天鹅之梦和大乔白蛇两件都想入手，但只要一件", "小乔天鹅之梦和大乔白蛇两件都想入手，任挑一款",
                  "小乔天鹅之梦和大乔白蛇，两件都想入手但有一件就行", "小乔天鹅之梦和大乔白蛇，预算凑一起"):
        filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦", "白蛇"])
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == ["天鹅之梦", "白蛇"]
    filters = FinderFilters(game="王者荣耀", keywords=["人脸包赔", "钻石"])
    for query in ("人脸包赔，历史最高段位在钻石", "人脸包赔，当前段位在钻石以上", "找回包赔，当前排位在钻石"):
        assert not service.requirements.joint_requirements(filters, query)
    filters = FinderFilters(game="王者荣耀", keywords=["小国标甄姬", "小乔"])
    for query in ("先看大国标甄姬，再把有小乔这个英雄的挑出来", "先看小国标甄姬，再把有小乔皮肤的挑出来",
                  "先看小国标甄姬，再把有大乔这个英雄的挑出来"):
        assert not service.requirements.joint_requirements(filters, query)


@pytest.mark.parametrize("words,text", [
    (["人脸包赔", "大司命"], "跳脸能包赔，进游戏能选大司命，有满足这两条的吗"),
    (["韩信", "必须:人脸包赔"], "韩信开了，支持人脸包赔，符合这两点就行"),
    (["人脸包赔", "至尊星耀"], "有没有人脸包赔的，我现在只打星耀，排位就选星耀哈"),
    (["星耀", "人脸包赔"], "人脸包赔，当前段位只选至尊星耀"),
    (["大国标狄仁杰", "狄仁杰超时空战士"], "收狄仁杰有大国标的，再选带超时空战士的"),
    (["狄仁杰超时空战士", "小国标狄仁杰"], "先看小国标狄仁杰，再挑有他的超时空战士的"),
    (["孙尚香魔法恋语", "李元芳九夏金橙"], "有大小姐的魔法恋语还带元芳的九夏金橙的没？星元里找"),
    (["李元芳九夏金橙", "孙尚香魔法恋语"], "星元里有元芳的九夏金橙，又带着大小姐的魔法恋语"),
])
def test_king_both_constraints_apply_to_each_native_request(website, monkeypatch, words, text):
    """明确两条、再筛同英雄的皮肤和两件星元都按交集查询，不能发出只有一项的请求。"""
    entries = [dict(game="王者荣耀", type="hero", canonical=h, alias=a)
               for h, a in (("孙尚香", "大小姐"), ("李元芳", "元芳"), ("狄仁杰", "狄仁杰"))]
    entries.extend(dict(game="王者荣耀", type="item", canonical=w, alias="星元-" + w)
                   for w in ("孙尚香魔法恋语", "李元芳九夏金橙"))
    entries.append(dict(game="王者荣耀", type="term", alias="星耀", canonical="至尊星耀"))
    monkeypatch.setattr(service.glossary, "search_entries", lambda db: entries)
    data, calls = website
    data["filter"] = [
        dict(PROPERTIES[1], title="人脸包赔", uniqueId="6#31", options=[dict(title="支持", vuids="人脸包赔")]),
        dict(PROPERTIES[1], title="段位", uniqueId="7#0", options=[dict(title="星耀", vuids="星耀")]),
        dict(PROPERTIES[2], title="星元皮肤", groups=[dict(title="星元", type="RELATION_PROPERTY",
             options=[dict(title=w, vuids=w) for w in ("孙尚香魔法恋语", "李元芳九夏金橙")])]),
        dict(PROPERTIES[2], uniqueId="20#0", groups=[dict(title="目录", type="RELATION_PROPERTY",
             options=[dict(title=w, vuids=w) for w in ("韩信", "大司命", "大国标狄仁杰", "小国标狄仁杰", "狄仁杰超时空战士")])])]
    filters = FinderFilters(game="王者荣耀", keywords=words)
    service.requirements.preserve_intent(filters, text, entries)
    search(filters, text=text, ai=True)
    assert len(calls) == 1
    assert {v for p in json.loads(calls[0]["property"]) for v in p["v_uid"]} == {
        w.removeprefix("必须:").replace("至尊星耀", "星耀") for w in words}
    for prefix in ("最好", "不要求", "任选一个，", "优先"):
        filters = FinderFilters(game="王者荣耀", keywords=words)
        service.requirements.preserve_intent(filters, prefix + text, entries)
        assert filters.keywords == words
        assert not service.requirements.joint_requirements(filters, prefix + text)


def test_king_pair_refinement_respects_owner_scope_and_choice():
    """另一个英雄的同名皮肤、不同国标和任选其一不能给当前组合增加硬条件。"""
    filters = FinderFilters(game="王者荣耀", keywords=["大国标狄仁杰", "狄仁杰超时空战士"])
    for text in ("狄仁杰有大国标的，再选带钟无艳超时空战士的", "狄仁杰有小国标的，再选带超时空战士的",
                 "狄仁杰有大国标的，不用再选带超时空战士的", "狄仁杰有大国标的，再选带超时空战士的也行"):
        assert not service.requirements.joint_requirements(filters, text)
    filters = FinderFilters(game="王者荣耀", keywords=["人脸包赔", "大司命"])
    for text in ("人脸包赔和大司命，满足这两条之一就行", "人脸包赔和大司命，不用满足这两条"):
        assert not service.requirements.joint_requirements(filters, text)


def test_king_current_season_rank_sends_only_the_explicit_rank(website):
    """赛季只修饰当下已点名段位，过去、最高、偏好、范围和不同段位不自动等值。"""
    data, calls = website
    data["filter"] = [dict(PROPERTIES[1], title="段位", options=[dict(title="钻石", vuids="diamond")])]
    for word, text in [("当前赛季钻石段位", "双排想拿个钻石段的，选当前赛季哈"),
                       ("本赛季段位永恒钻石", "本赛季选钻石段位"), ("本赛季的钻石段", "这赛季排位钻石"),
                       ("当前赛季钻石段位", "预算不限，只看当前赛季钻石")]:
        calls.clear()
        filters = FinderFilters(game="王者荣耀", keywords=["必须:" + word], platform="苹果微信")
        service.requirements.preserve_intent(filters, text, [])
        assert filters.keywords == ["必须:钻石"]
        search(filters, ai=True, text=text)
        assert len(calls) == 1 and json.loads(calls[0]["property"])[0]["v_uid"] == ["diamond"]
    for text in ("上赛季钻石", "本赛季最高段位钻石", "本赛季不要钻石", "本赛季最好钻石",
                 "本赛季钻石以上", "本赛季铂金", "本赛季钻石或星耀", "当前赛季只买钻石皮肤",
                 "本赛季钻石到星耀", "这赛季用钻石抽水晶", "本赛季排位最高打到钻石"):
        filters = FinderFilters(game="王者荣耀", keywords=["当前赛季钻石段位"])
        service.requirements.preserve_intent(filters, text, [])
        assert filters.keywords == ["当前赛季钻石段位"]


@pytest.mark.parametrize("text", [
    "小乔要天鹅之梦，大乔得有白蛇", "小乔天鹅之梦，大乔白蛇也要，同号就行",
    "一起收小乔天鹅之梦跟大乔白蛇的", "天鹅之梦和白蛇得能轮换", "天鹅之梦和白蛇，有一起的吗",
    "天鹅之梦跟白蛇都买了的", "两件皮肤一块的，天鹅之梦给小乔，白蛇给大乔",
    "天鹅之梦和白蛇，两项都买了", "天鹅之梦跟白蛇，两件轮换",
    "一次拿到这两个星传说吗 小乔天鹅之梦 大乔白蛇", "想凑天鹅之梦白蛇，小乔跟大乔一人一件",
])
def test_king_explicit_two_skin_purchase_only_with_both_styles(text):
    """同号、轮换、一起收和两件都买了只限定被点名的两款，偏好和备选不收紧。"""
    entries = TERMS + [dict(game="王者荣耀", type="skin", canonical="白蛇", hero="大乔")]
    entries.extend(dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("小乔", "大乔"))
    for prefix in ("", "不要", "不要求", "最好", "任选其一，"):
        filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦", "白蛇"])
        service.requirements.preserve_intent(filters, prefix + text, entries)
        assert filters.keywords == (["天鹅之梦", "白蛇"] if prefix else ["必须:天鹅之梦", "必须:白蛇"])
    for query in ("天鹅之梦跟白蛇，预算一起算", "一起收天鹅之梦和别的皮肤", "天鹅之梦和白蛇，能不同号"):
        filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦", "白蛇"])
        service.requirements.preserve_intent(filters, query, entries)
        assert filters.keywords == ["天鹅之梦", "白蛇"]


def test_king_joint_hero_unlock_requires_explicitly_named_pair():
    """两名英雄一起解锁才同时必选，不补原话里没有出现的英雄。"""
    entries = [dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("夏洛特", "大司命")]
    for query, hard in [("一个夏洛特一个大司命，一起解锁的", True), ("夏洛特，大司命，两人都选上", True),
                        ("夏洛特或大司命，一起解锁也行", False), ("夏洛特和金蝉一起解锁", False),
                        ("夏洛特和大司命，不用一起解锁", False)]:
        filters = FinderFilters(game="王者荣耀", keywords=["夏洛特", "大司命"])
        service.requirements.preserve_intent(filters, query, entries)
        assert all(w.startswith("必须:") for w in filters.keywords) == hard
    for text, both in [("夏洛特、大司命两个人的所有皮肤一次收全", True),
                       ("夏洛特、大司命两个人的所有皮肤不用一次收全", False)]:
        filters = FinderFilters(game="王者荣耀", keywords=["夏洛特全皮", "大司命全皮"])
        service.requirements.preserve_intent(filters, text, entries)
        assert all(w.startswith("必须:") for w in filters.keywords) == both
