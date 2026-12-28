"""AIFINDER-01 AIFINDER-02 相似话术仅复用同游戏释义，保留当次条件并隔离评测。"""
from unittest.mock import patch

import pytest

from app.workbench.ai_finder import model_client, requirements, service
from app.workbench.ai_finder.schemas import FinderFilters


@pytest.mark.parametrize("text,words,expected", [
    ("皮肤数就选521这个数，必须正好", ["皮肤数正好521"], ["皮肤数521到521"]),
    ("想拿个皮肤恰好二百套的", ["皮肤恰好200个"], ["皮肤数200到200"]),
    ("皮肤总量恰好168件，实际段位黄金", ["必须:皮肤恰好168个", "必须:黄金"],
     ["必须:皮肤数168到168", "必须:黄金"]),
    ("传说皮数量卡在十二款整", ["传说皮肤数12"], ["传说皮肤数12到12"]),
    ("只想看传说档皮肤刚好28个的号", ["传说皮肤数28个"], ["传说皮肤数28到28"]),
    ("荣耀典藏总量一件整的", ["典藏皮肤数至少1"], ["典藏皮肤数1到1"]),
    ("珍品传说品质的皮要正好八件，其他品质没要求", ["珍品传说皮肤数正好8个"], ["珍品传说皮肤数8到8"]),
    ("想拿个生涯场次等于三千场整的号", ["总场次等于3000"], ["总场次3000到3000"]),
    ("想拿个生涯场次等于三千场整的号", ["总场次为3000"], ["总场次3000到3000"]),
    ("生涯场次等于三千场整", ["必须:总场次 = 3000 场"], ["必须:总场次3000到3000"]),
    ("生涯场次等于三千场整", ["生涯场次：三千局"], ["总场次3000到3000"]),
    ("生涯场次等于三千场整", ["总场次3000场整"], ["总场次3000到3000"]),
    ("农场等级恰好十六级", ["农场等级为16级"], ["农场等级16到16"]),
    ("皮肤数正好521件", ["皮肤数＝521"], ["皮肤数521到521"]),
    ("传说皮肤数恰好12款", ["必须:传说皮肤数为12"], ["必须:传说皮肤数12到12"]),
    ("总共刚好500场，另外农场等级已有十级以上", ["总场次500", "农场等级至少10"],
     ["总场次500到500", "农场等级至少10"]),
    ("农场我想接手的是整整十三级的", ["农场等级至少13"], ["农场等级13到13"]),
    ("选个农场级别恰好十六，另外能玩英雄戈娅的", ["农场等级16", "戈娅"], ["农场等级16到16", "戈娅"]),
    ("皮肤总量三百到四百套，典藏档皮肤三件至五件", [], ["典藏皮肤数3到5", "皮肤数300到400"]),
    ("生涯场次一千五百场到两千场，农场等级从十到十三级", [], ["总场次1500到2000", "农场等级10到13"]),
    ("皮肤总量三百到四百套，至少350件", ["必须:皮肤至少350个"], ["必须:皮肤至少350个", "皮肤数300到400"]),
])
def test_spoken_account_and_quality_counts_preserve_numeric_bounds(text, words, expected):
    """按原话还原属性和上下界，保留并列资产与独立预算。"""
    result = FinderFilters(game="王者荣耀", keywords=words, price_min=600, price_max=7500)
    requirements.preserve_intent(result, f"王者，{text}，从600到7500元这档", [])
    assert result.keywords == expected
    assert (result.price_min, result.price_max) == (600, 7500)


def test_spoken_counts_never_bind_to_other_assets_or_uncertain_limits():
    """数字必须归属于明确的账号属性，排除英雄、排位、软要求与预算。"""
    for text in ("小乔的皮肤总量恰好十款", "小乔总共刚好500场", "排位总共刚好500局",
                 "农场级别恰好十六左右", "农场等级恰好1600元", "农场级别恰好十六以上",
                 "皮肤总量就选521这个数", "传说档皮肤刚好28个起", "不要传说皮数量卡在十二款整",
                 "最好生涯场次等于三千场整", "生涯场次等于三千场到四千场",
                 "星传说皮肤总量正好一件", "传说档皮肤十五到十二件", "想拿个皮肤恰好二百套左右",
                 "皮肤数300，正好2000元", "不等于五款皮肤", "生涯场次刚好三千场整以上"):
        result = FinderFilters(game="王者荣耀")
        requirements.preserve_intent(result, "王者，" + text, [])
        assert not any(service.matching.number_filter(w) for w in result.keywords), text


@pytest.mark.parametrize("text,words,expected", [
    ("王者收号，刚好450皮的来", ["皮肤刚好450个"], ["皮肤数450到450"]),
    ("刚好450皮的来", ["皮数=450"], ["皮肤数450到450"]),
    ("王者只收恰好五百皮的", ["必须:500皮", "皮肤数至少500"], ["必须:皮肤数500到500"]),
    ("皮肤一共333件不多不少，还要开了韩信", ["必须:皮肤333个", "必须:韩信"],
     ["必须:皮肤数333到333", "必须:韩信"]),
    ("皮肤总共三百件不多不少", ["皮肤一共300件不多不少"], ["皮肤数300到300"]),
    ("传说皮数正好17的王者 再卡个贵族8", ["传说皮肤数17", "V8"], ["传说皮肤数17到17", "V8"]),
    ("传说皮肤数量恰好十三", ["必须:传说皮数 = 13"], ["必须:传说皮肤数13到13"]),
    ("别的随便，只有无双皮这个数刚好要九件", ["无双皮肤数至少9"], ["无双皮肤数9到9"]),
    ("典藏只想拿三件整，收王者荣耀", ["典藏皮肤数至少3"], ["典藏皮肤数3到3"]),
    ("传说皮这个数恰好要十二个", ["必须:传说皮肤数恰好要12"], ["必须:传说皮肤数12到12"]),
    ("珍品传说我只想收五件整", ["珍品传说皮数5"], ["珍品传说皮肤数5到5"]),
    ("无双皮我只收正好一个的那种，同时传说皮起码10个", ["必须:无双皮肤数正好1个", "传说皮肤数至少10"],
     ["必须:无双皮肤数1到1", "传说皮肤数至少10"]),
    ("想要贵十的，另外珍品传说刚巧三件才合适", ["V10", "珍品传说皮肤数3个"],
     ["V10", "珍品传说皮肤数3到3"]),
    ("总场数卡八百整，另外得带一百件以上皮肤", ["必须:总场次至少800", "必须:皮肤至少100个"],
     ["必须:总场次800到800", "必须:皮肤至少100个"]),
    ("生涯总场数卡在1200整", ["总场数卡1200整"], ["总场次1200到1200"]),
    ("农场卡20级整，皮肤至少220个，喜欢数字2", ["农场等级20级", "皮肤至少220个", "数字2"],
     ["农场等级20到20", "皮肤至少220个"]),
    ("农场卡20级整，喜欢数字2", ["农场等级20级", "喜欢数字2"], ["农场等级20到20"]),
    ("农场卡在二十三级整", ["必须:农场等级 = 23 级"], ["必须:农场等级23到23"]),
    ("农场卡20级整，昵称喜欢数字2", ["农场等级20", "数字2"], ["农场等级20到20", "数字2"]),
    ("农场卡20级整，喜欢数字2", ["农场等级20", "必须:数字2"], ["农场等级20到20", "必须:数字2"]),
])
def test_exact_counts_with_short_units_keep_other_filters(text, words, expected):
    """有明确等值信号才合并数量简写，保留其他资产、上下限及金额。"""
    result = FinderFilters(game="王者荣耀", keywords=words, price_max=3200)
    requirements.preserve_intent(result, "王者，" + text, [])
    assert result.keywords == expected
    assert result.price_max == 3200


def test_short_count_forms_do_not_turn_ranges_preferences_or_hero_stats_into_exact_totals():
    """场次归属、星元、排位、单英雄、近似值以及仅有数字的描述均不能当作整号等值。"""
    for text in ("刚好450皮以上", "最好刚好四百皮", "刚好450皮肤碎片", "小乔刚好八皮",
                 "传说皮数正好17元", "传说皮数正好17到19", "传说皮数正好17以上",
                 "珍品传说刚巧三件起", "无双皮我只收正好一个以上", "星传说皮数正好3",
                 "无双皮这个数刚好要九件以上", "无双皮这个数刚好要九件到十二件",
                 "典藏只想拿三件", "典藏只想拿三件整以上", "最好典藏只想拿三件整",
                 "农场卡在20级左右", "农场卡20级", "生涯总场数卡800整以上", "总场数卡八百",
                 "排位总场数卡八百整", "小乔总场数卡八百整", "总场数卡800到900场",
                 "排位总场次卡八百整", "小乔总场次卡800整", "本赛季总场次800整",
                 "皮肤一共333件", "刚好450皮到500皮", "不需要农场卡20级整"):
        result = FinderFilters(game="王者荣耀")
        requirements.preserve_intent(result, "王者，" + text, [])
        assert not any(rule.low == rule.high for word in result.keywords
                       if (rule := service.matching.number_filter(word))), text


def test_exact_skin_counts_replace_split_bounds_and_keep_other_requirements():
    """同一整号数量合并成等值区间，品质数量不串到整号或预算。"""
    for text, words, expected in (
        ("专收卡整百皮肤的，这次只看正好三百款的号", ["皮肤至少300个", "皮肤最多300个"], ["皮肤数300到300"]),
        ("全号皮肤恰好520件的，还得带英雄嬴政", ["必须:皮肤恰好520个", "必须:嬴政"],
         ["必须:皮肤数520到520", "必须:嬴政"]),
        ("珍品传说一共只有两款的有么？而且得有韩信", ["必须:珍品传说", "必须:韩信"],
         ["必须:珍品传说皮肤数2到2", "必须:韩信"]),
        ("皮肤数正好四百零三款，典藏只有五个", ["皮肤数至少403", "典藏皮肤最多5款"],
         ["皮肤数403到403", "典藏皮肤数5到5"]),
        ("刚好三百六十五个皮肤，预算800元", [], ["皮肤数365到365"]),
        ("总场次我想要显示正好1000场的，不多不少", ["总场次至少1000"], ["总场次1000到1000"]),
    ):
        result = FinderFilters(game="王者荣耀", keywords=words, price_max=800)
        requirements.preserve_intent(result, "王者荣耀，" + text, [])
        assert result.keywords == expected
        assert result.price_max == 800


def test_requested_quality_total_does_not_imply_owning_the_whole_series():
    """精确品质数量替换模型臆加的同品质全皮，同时保留其他英雄的全皮要求。"""
    for label in ("珍品传说全皮", "珍品传说满皮", "珍品传说全皮肤", "珍品传说全套"):
        result = FinderFilters(game="王者荣耀", keywords=["必须:" + label, "必须:韩信", "小乔全皮"])
        terms = [dict(game="王者荣耀", type="hero", alias="小乔", canonical="小乔")]
        requirements.preserve_intent(result, "王者珍品传说一共只有两款，而且得有韩信这个英雄，小乔要全皮", terms)
        assert result.keywords == ["必须:珍品传说皮肤数2到2", "必须:韩信", "小乔全皮"]
    result = FinderFilters(game="王者荣耀", keywords=["必须:珍品传说全皮"])
    requirements.preserve_intent(result, "王者要求珍品传说全皮", [
        dict(game="王者荣耀", type="term", canonical="珍品传说全套")])
    assert result.keywords == ["必须:珍品传说全套"]


def test_spoken_numeric_order_and_ranges_do_not_pick_up_budget_values():
    """口语中数量前置、显示值、总数与价格共存时，只修对应属性。"""
    for text, words, expected in (
        ("王者，皮肤总共正好是388件就行，最高出2600", ["皮肤388个"], ["皮肤数388到388"]),
        ("王者，总皮肤数显示正好400，另一个条件要有赵云", ["皮肤数正好400", "赵云"],
         ["皮肤数400到400", "赵云"]),
        ("王者，皮肤有330到355件，价格从1200到2600元", ["皮肤数1200到2600"], ["皮肤数330到355"]),
        ("王者，两套无双皮不多不少，还得是贵九", ["必须:无双皮肤数2个", "必须:V9"],
         ["必须:无双皮肤数2到2", "必须:V9"]),
        ("王者想收刚好七件典藏，农场十六级以上", ["典藏皮肤数7", "农场等级至少16"],
         ["典藏皮肤数7到7", "农场等级至少16"]),
        ("王者，珍品传说只收正好七个这个数", ["珍品传说皮肤数正好7个"], ["珍品传说皮肤数7到7"]),
        ("王者，珍品传说1件整", ["珍品传说皮肤数至少1"], ["珍品传说皮肤数1到1"]),
        ("王者，皮肤数三百个整，预算5000", ["皮肤至少300个"], ["皮肤数300到300"]),
        ("王者，农场等级要刚刚好18级，还得有英雄韩信", ["必须:农场等级18级", "必须:韩信"],
         ["必须:农场等级18到18", "必须:韩信"]),
        ("王者，生涯总场数一千八到两千二之间", ["总场次下限1800到2200"], ["总场次1800到2200"]),
    ):
        result = FinderFilters(game="王者荣耀", keywords=words, price_max=2600)
        requirements.preserve_intent(result, text, [])
        assert result.keywords == expected and result.price_max == 2600, text
    for text in ("两件无双皮就行", "最好刚好七件典藏", "刚好七件典藏起", "刚好七件典藏以上",
                 "刚好七件典藏或者无双", "刚好七件典藏皮肤碎片", "皮肤正好400元", "总皮肤数显示正好4000元",
                 "皮肤总共正好是388件以上", "刚好七件典藏到九件", "王者，皮肤有360到320件",
                 "我有500到600元，想买皮肤多的"):
        result = FinderFilters(game="王者荣耀")
        requirements.preserve_intent(result, text, [])
        assert all(not service.matching.number_filter(w) for w in result.keywords), text
    f = FinderFilters(game="王者荣耀", keywords=["星传说至少2个"])
    requirements.preserve_intent(f, "王者，另要星传说至少2个", [])
    assert f.keywords == ["星传说至少2个"]


def test_known_vip_and_positive_identity_phrases_keep_their_scope():
    """模型叠加贵族和 V 前缀时按明确等级查，正向要求二次实名不影响人脸。"""
    for text, raw, expected in (
        ("王者，贵族那栏正好八级", "贵族V8", "贵族等级8"),
        ("王者，能二次实名，同时不要刷脸", "必须:二次实名", "必须:实名可改"),
        ("王者，二次实名没有也行", "二次实名", "二次实名"),
        ("王者，不能二次实名", "二次实名", "二次实名"),
    ):
        f = FinderFilters(game="王者荣耀", keywords=[raw])
        requirements.preserve_intent(f, text, [])
        assert f.keywords == [expected]


def test_named_hero_collections_and_explicit_lifetime_count_stay_scoped():
    """两名英雄全皮不能要求整号全皮，明确整号场次也不能当作价格。"""
    terms = [dict(game="王者荣耀", type="hero", canonical=h, alias=h) for h in ("黄忠", "狄仁杰")]
    for text, keep in (("黄忠和狄仁杰我都玩，得两个都给全皮", False),
                       ("黄忠和狄仁杰都给全皮，还要整号全皮肤", True)):
        f = FinderFilters(game="王者荣耀", keywords=["必须:黄忠全皮", "必须:狄仁杰全皮", "全皮肤"])
        requirements.preserve_intent(f, "王者，" + text, terms)
        assert ("全皮肤" in f.keywords) is keep
        assert {"必须:黄忠全皮", "必须:狄仁杰全皮"} <= set(f.keywords)
    for text, exact in (("全号打了666场整有吗", True), ("排位打了666场整", False), ("全号打了666场左右", False)):
        f = FinderFilters(game="王者荣耀", keywords=["总场次666场"])
        requirements.preserve_intent(f, "王者" + text, [])
        assert ("总场次666到666" in f.keywords) is exact


def test_vip_and_real_name_with_explicit_second_condition():
    """明确在指定贵族或实名状态的号里再选资产，不能混入只满足其一的候选。"""
    for words, text in (
        (["V6", "必须:不知火舞"], "V6号上需要解锁火舞，不能少这个英雄"),
        (["V8", "娜可露露"], "安卓微信v8顺带要娜可露露英雄"),
        (["实名可改", "一生所爱"], "筛了能换实名的以后，再找里面带露娜一生所爱"),
        (["实名可改", "艾琳"], "实名能再改 带艾琳"),
    ):
        f = FinderFilters(game="王者荣耀", keywords=words)
        assert requirements.joint_requirements(f, text)
        assert not requirements.joint_requirements(f, text + "，这两个条件任选")


def test_exact_count_requires_clear_scope_not_a_preference_or_retraction():
    """不把某个英雄、某类皮肤的数量或模糊表达改为整号等值条件。"""
    for text in ("不用正好三百款皮肤", "皮肤正好300款左右", "皮肤正好300款或320款",
                 "最好皮肤正好300件", "皮肤正好300个以上", "皮肤正好三百多款", "皮肤正好三百款起",
                 "皮肤正好三百款取消", "皮肤正好三百款，改成四百款", "小乔的皮肤正好十款",
                 "珍品传说皮肤只有两款也行", "无双皮肤正好两款以上", "皮肤碎片正好三百个"):
        result = FinderFilters(game="王者荣耀")
        requirements.preserve_intent(result, "王者荣耀，" + text, [dict(type="hero", alias="小乔", canonical="小乔")])
        assert result.keywords == [], text


def test_separately_requested_hero_and_skin_are_both_required_without_changing_choices():
    """客户点名英雄与皮肤时补回被模型合并掉的英雄，保留任选和偏好。"""
    terms = [dict(game="王者荣耀", type="hero", alias="小乔", canonical="小乔"),
             dict(game="王者荣耀", type="skin", hero="小乔", alias="黑鹅", canonical="天鹅之梦")]
    for text in ("王者荣耀 安卓QQ 有小乔和天鹅之梦", "王者荣耀，小乔＋黑鹅"):
        filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦"])
        requirements.preserve_intent(filters, text, terms)
        assert set(filters.keywords) == {"必须:小乔", "必须:天鹅之梦"}
    for text in ("王者荣耀，小乔或天鹅之梦", "王者荣耀，小乔的天鹅之梦", "王者荣耀，最好有小乔和天鹅之梦"):
        filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦"])
        requirements.preserve_intent(filters, text, terms)
        assert filters.keywords == ["天鹅之梦"]


def test_similar_phrases_keep_current_search_constraints():
    """只学习本次提到的简称，不携带旧预算、区服、其他商品或排除条件。"""
    rows = [dict(purpose="train", status="approved",
                 requirement="王者荣耀 苹果微信 8847以内 要黑鹅，不要二次",
                 expected=dict(game="王者荣耀", platform="苹果微信", price_max=8847, region="老区",
                               keywords=["天鹅之梦"], exclude_keywords=["二次人脸"]))]
    terms = [dict(game="王者荣耀", alias="天鹅之梦", canonical="天鹅之梦", type="skin")]
    website = [{"data": {"list": [{"id": 1, "title": "王者荣耀"}]}},
               {"data": [{"id": 2, "title": "安卓QQ"}]}, {"data": []},
               {"data": {"list": [{"id": 1, "title": "安卓QQ 天鹅之梦", "price": "2200"},
                                  {"id": 2, "title": "苹果微信 天鹅之梦", "price": "1200"},
                                  {"id": 3, "title": "安卓QQ 天鹅之梦", "price": "8000"}]}},
               {"data": {"list": []}}, {"data": {"id": 1, "game_title": "王者荣耀", "price": "2200"}}]
    with patch.object(service.glossary, "search_entries", return_value=terms), \
         patch.object(requirements.samples, "load", return_value=rows), \
         patch.object(service.client, "call_api", side_effect=website), \
         patch.object(model_client, "call_json", side_effect=[
             FinderFilters(game="王者荣耀", keywords=["黑鹅"]),
             {"reviews": [{"slot": 1, "decision": "fit", "cue": ""}]},
         ]) as call:
        result, items, *_ = service.search(object(), "王者 安卓QQ 2500以内 想要黑鹅", "", 20)
    parse, review = call.call_args_list
    prompt = parse.args[1]
    assert "黑鹅" in review.args[2] and "天鹅之梦" in review.args[2]
    assert all(word not in review.args[2] for word in ("8847", "老区", "苹果微信", "二次人脸"))
    assert "黑鹅" in prompt and all(word not in prompt for word in ("8847", "老区", "苹果微信 8847"))
    assert result.keywords == ["天鹅之梦"] and result.exclude_keywords == []
    assert result.platform == "安卓QQ" and result.price_max == 2500
    assert [item.id for item in items] == [1]


def test_similar_phrase_scope_and_conflicting_meanings():
    """同一说法有不同解释时不猜，异游戏、停用、评测、未提及和未知游戏均不学习。"""
    terms = [dict(game="王者荣耀", alias=name, canonical=name) for name in ("天鹅之梦", "青蛇")]
    base = dict(purpose="train", status="approved", requirement="王者荣耀，想要黑鹅",
                expected=dict(game="王者荣耀", keywords=["天鹅之梦"]))
    other = dict(base, requirement="王者荣耀，带黑鹅", expected=dict(game="王者荣耀", keywords=["青蛇"]))

    def identify(query, rows, entries=terms):
        with patch.object(requirements.samples, "load", return_value=rows), \
             patch.object(model_client, "call_json", return_value=FinderFilters(game="王者荣耀", keywords=["黑鹅"])) as call:
            result = requirements.parse_with_ai(object(), query, entries)
        return result.keywords, call.call_args.args[1]

    query = "王者荣耀，预算4000，要黑鹅"
    for field, value in (("purpose", "test"), ("purpose", "validation"), ("status", "pending"), ("status", "rejected")):
        assert identify(query, [base, {**other, field: value}])[0] == ["天鹅之梦"]
    assert identify(query, [base, other])[0] == ["黑鹅"]
    for text in ("要黑鹅", "和平精英要黑鹅", "王者荣耀或和平精英要黑鹅", "王者荣耀只要青蛇"):
        assert "黑鹅" not in identify(text, [base])[1]
    assert identify(query, [base], [terms[1]])[0] == ["黑鹅"]
    assert identify(query, [base], [*terms, dict(game="王者荣耀", alias="黑鹅", canonical="青蛇")])[0] != ["天鹅之梦"]


def test_employee_correction_reused_until_withdrawal_without_leaking_to_evaluation(client, headers, db):
    """员工纠正随保存和撤回生效，普通搜索可参考，辅助填写和独立评测不引用。"""
    from app.settings.field_definitions.games.game_catalog import CatalogDraft, save_entry
    from app.settings.field_definitions.games.game_types import create_game_type
    from app.workbench.ai_finder import glossary

    game = create_game_type(db, name="示例游戏", actor="pytest")
    save_entry(db, game.id, CatalogDraft(kind="item", name="月光宝盒"), "pytest")
    entries = glossary.search_entries(db)
    path = "/api/ai-training/finder"
    saved = client.post(path, headers=headers, json={
        "request_id": "finder-correction", "game_id": game.id, "feedback": "correct",
        "input": "示例游戏 6500以内 要月盒", "output": "错误答案",
        "correction": "示例游戏 · 6500元以内 · 月光宝盒 · 私人备注",
    })
    assert saved.status_code == 200, saved.text
    query = "示例游戏，想找月盒，预算2000"
    samples = "/api/ai-finder/samples"
    sample = client.post(samples, headers=headers, json={
        "requirement": query, "purpose": "test", "expected": {"game": game.name, "keywords": ["月光宝盒"]},
    }).json()
    with patch.object(model_client, "call_json", side_effect=lambda *a, **kw: FinderFilters(
            game=game.name, keywords=["月盒"])) as call:
        result = requirements.parse_with_ai(db, query, entries)
        evaluation = client.post(f'{samples}/{sample["id"]}/evaluate', headers=headers)
        suggestion = client.post(samples + "/suggest", headers=headers, json={"requirement": query})
        item = saved.json()
        withdrawn = client.post(f'{path}/{item["id"]}/review', headers=headers,
                                json={"version": item["version"], "status": "withdrawn"})
        after = requirements.parse_with_ai(db, query, entries)
    assert evaluation.status_code == suggestion.status_code == withdrawn.status_code == 200
    assert result.keywords == ["月光宝盒"] and after.keywords == ["月盒"]
    business, *isolated = [args.args[1] for args in call.call_args_list]
    assert "月盒" in business and all(s not in business for s in ("私人备注", "6500", "错误答案"))
    assert all("月盒" not in prompt for prompt in isolated)
    assert not evaluation.json()["fields"]["keywords"] and suggestion.json()["filters"]["keywords"] == ["月盒"]


def test_revised_collection_respects_cancellation_and_trailing_indifference():
    """客户撤回全收集或明确不限时，保留未取消的独立条件。"""
    for text, expected in (
        ("最初要全英雄全皮，现在不用全英雄也不用全皮了，要白虎志", ["白虎志"]),
        ("要全英雄，整号全皮无所谓，最好有白虎志", ["白虎志", "全英雄"]),
        ("全英雄不限，想找白虎志", ["白虎志"]),
        ("不要求全英雄，现在改成要全英雄，白虎志", ["白虎志", "全英雄"]),
        ("全英雄，区服不限，白虎志", ["白虎志", "全英雄"]),
    ):
        filters = FinderFilters(game="王者荣耀", keywords=["全英雄", "全皮肤", "白虎志"] if "全皮" in text
                                else ["白虎志", "全英雄"])
        requirements.preserve_intent(filters, text, [])
        assert sorted(filters.keywords) == sorted(expected) and not filters.exclude_keywords


def test_indifferent_skin_volume_is_not_a_search_constraint():
    """不要求皮肤多不代表必须皮肤多，也不代表排除皮肤多的账号。"""
    for phrase in ("不要求皮肤多", "皮肤多无所谓", "不用皮肤多"):
        filters = FinderFilters(game="王者荣耀", keywords=["天鹅之梦", "皮肤多"], exclude_keywords=["皮肤多"])
        requirements.preserve_intent(filters, f"王者，{phrase}，想要天鹅之梦", [])
        assert filters.keywords == ["天鹅之梦"] and not filters.exclude_keywords
    negative = FinderFilters(game="王者荣耀", exclude_keywords=["皮肤多"])
    requirements.preserve_intent(negative, "排除皮肤多的", [])
    assert negative.exclude_keywords == ["皮肤多"] and not negative.keywords


def test_cancelled_skin_minimum_is_replaced_without_dropping_preferences():
    """取消旧下限时只移除原数量要求，独立的偏好和皮肤名继续生效。"""
    filters = FinderFilters(game="王者荣耀", keywords=["皮肤至少480个", "白虎志", "皮肤偏好400个"])
    requirements.preserve_intent(filters, "皮肤至少480个这个条件取消，改成至少320个，最好400个，白虎志", [])
    assert set(filters.keywords) == {"皮肤至少320个", "白虎志", "皮肤偏好400个"}


def test_new_explicit_price_range_supersedes_old_quote():
    """报价范围改口时更新两端，不能把皮肤数量或区服当成新报价。"""
    for suffix, expected in (("现在只看3000到4000元", (3000, 4000)),
                             ("现在只看300到400个皮肤", (2500, 4500)),
                             ("现在只看30到40区", (2500, 4500))):
        with patch.object(model_client, "call_json", return_value=FinderFilters(game="王者荣耀")):
            filters = requirements.parse_with_ai(None, "王者，原本报价范围是2500至4500元，" + suffix)
        assert (filters.price_min, filters.price_max) == expected


def test_current_budget_and_platform_survive_incomplete_or_conflicting_model_output():
    """明确单一平台和价格上限优先，排除平台、多个可选平台和数量不能变成硬条件。"""
    for guess in ({}, {"price_max": 8847, "platform": "苹果微信"}):
        with patch.object(model_client, "call_json", return_value=FinderFilters(game="王者荣耀", **guess)):
            filters = requirements.parse_with_ai(None, "王者荣耀 安卓QQ 3000以内")
        assert filters.platform == "安卓QQ" and filters.price_max == 3000
    for query in ("王者荣耀 不要安卓QQ", "王者荣耀 安卓QQ或苹果微信", "王者荣耀 皮肤数500以内"):
        with patch.object(model_client, "call_json", return_value=FinderFilters(game="王者荣耀")):
            filters = requirements.parse_with_ai(None, query)
        assert filters.platform is None and filters.price_max is None
    for text, amount in (("预算3千", 3000), ("预算3k", 3000), ("预算3,500", 3500),
                         ("预算1万5", 15000), ("不要3000以内", None), ("最好3000以内", None)):
        with patch.object(model_client, "call_json", return_value=FinderFilters(price_max=amount)):
            assert requirements.parse_with_ai(None, text).price_max == amount
    with patch.object(model_client, "call_json", return_value=FinderFilters()):
        filters = requirements.parse_with_ai(None, "王者荣耀安卓Q 3000以内，最好有天鹅，不要二次")
    assert filters.platform == "安卓QQ" and filters.price_max == 3000




def test_similar_training_respects_aliases_and_does_not_guess_from_unrelated_text():
    """同游戏全名和别名可互认，不把单字英雄或未提及的排除项教给无关形容词。"""
    terms = [dict(game="王者荣耀", alias=k, canonical=v) for k, v in (
        ("天鹅之梦", "天鹅之梦"), ("天鹅", "天鹅之梦"), ("瑶", "瑶"))]
    rows = [dict(purpose="train", requirement="王者荣耀3000以内要天鹅", expected={"keywords": ["天鹅之梦"]}),
            dict(purpose="train", requirement="王者荣耀 要瑶 性价比高", expected={"keywords": ["瑶"]}),
            dict(purpose="train", requirement="王者荣耀 想要黑鹅", expected={"exclude_keywords": ["二次人脸"]})]
    with patch.object(requirements.samples, "load", return_value=rows), \
         patch.object(model_client, "call_json", side_effect=lambda *a, **kw: FinderFilters(game="王者荣耀")) as call:
        requirements.parse_with_ai(object(), "王者预算三千，想要天鹅之梦", terms)
        requirements.parse_with_ai(object(), "王者荣耀 性价比高 要黑鹅", terms)
    related, unrelated = [c.args[1] for c in call.call_args_list]
    assert '"标准词": ["天鹅之梦"]' in related and '"标准词":' not in unrelated


def test_explicit_current_face_exclusion_and_chinese_budget_survive_model_omissions():
    """买家明确排除二次时保留该条件，不能把二次实名或不限制人脸理解为排除。"""
    for query, high in (("王者预算三千，想要天鹅之梦", 3000), ("王者荣耀预算两千以内", 2000),
                        ("王者荣耀预算五千五百元", 5500), ("王者荣耀预算三千五", None)):
        with patch.object(model_client, "call_json", return_value=FinderFilters(game="王者荣耀")):
            assert requirements.parse_with_ai(None, query).price_max == high
    with patch.object(model_client, "call_json", return_value=FinderFilters(keywords=["二次"])):
        result = requirements.parse_with_ai(None, "王者荣耀安卓Q，预算5000，必须有天鹅，不要二次")
    assert result.keywords == [] and result.exclude_keywords == ["二次人脸"]
    for query in ("不要二次实名", "二次无所谓", "不要二次或者实名不可改", "不要求无二次"):
        with patch.object(model_client, "call_json", return_value=FinderFilters()):
            assert requirements.parse_with_ai(None, query).exclude_keywords == []


def test_learned_exclusions_never_switch_game_or_direction():
    """同游戏排除说法可以复用，不能影响相反诉求或在解析到不同游戏后继续改写条件。"""
    rows = [dict(purpose="train", requirement="王者荣耀不要刷脸", expected={"exclude_keywords": ["二次人脸"]})]
    for game, query, expected in (("王者荣耀", "王者 排除刷脸", "二次人脸"),
                                  ("王者荣耀", "王者 要刷脸", "刷脸"),
                                  ("光遇", "王者 排除刷脸", "刷脸")):
        guess = FinderFilters(game=game, exclude_keywords=["刷脸"]) if "排除" in query else FinderFilters(
            game=game, keywords=["刷脸"])
        with patch.object(requirements.samples, "load", return_value=rows), \
             patch.object(model_client, "call_json", return_value=guess):
            result = requirements.parse_with_ai(object(), query, [])
        assert (result.exclude_keywords if "排除" in query else result.keywords) == [expected]


def test_honor_of_kings_search_includes_approved_examples_and_current_conditions():
    """王者搜索追加满皮规则及启用的合成示例，保留本次需求与实查的同义词。"""
    example = "安卓微信找王者，要全英雄，但只有露娜需要满皮，最高6000"
    rows = [dict(purpose="train", status="approved", requirement=example,
                 expected=dict(game="王者荣耀", keywords=["全英雄", "露娜全皮"], exclude_keywords=[])),
            dict(purpose="train", status="approved", requirement="王者荣耀，想要黑鹅",
                 expected=dict(game="王者荣耀", keywords=["天鹅之梦"]))]
    terms = [dict(game="王者荣耀", alias="天鹅之梦", canonical="天鹅之梦"),
             dict(game="和平精英", alias="其他游戏词", canonical="其他游戏词")]
    query = "王者，安卓QQ，李白满皮，想要黑鹅，预算3100"
    with patch.object(service.glossary, "search_entries", return_value=terms), \
         patch.object(requirements.samples, "load", return_value=rows), \
         patch.object(service.client, "call_api", side_effect=[
             {"data": {"list": [{"id": 1, "title": "王者荣耀"}]}},
             {"data": [{"id": 2, "title": "安卓QQ"}]}, {"data": []}, {"data": {"list": []}}]), \
         patch.object(model_client, "call_json", return_value=FinderFilters(
             game="王者荣耀", keywords=["李白全皮", "黑鹅"])) as call:
        result, *_ = service.search(object(), query, "", 20)
    _, prompt, submitted = call.call_args.args
    assert submitted == query and call.call_args.kwargs["max_tokens"] == 1000
    assert "先判断满皮的范围" in prompt and "指定多个英雄" in prompt
    assert "其他游戏词" not in prompt and "天鹅之梦" in prompt
    assert example in prompt and '["全英雄", "露娜全皮"]' in prompt
    assert result.keywords == ["李白全皮", "天鹅之梦"]
    assert result.price_max == 3100 and result.platform == "安卓QQ"


def test_honor_of_kings_guide_respects_game_scope_and_training_isolation():
    """未知、多游戏和独立评测不带王者规则，原话命中与没有样本时均保留规则。"""
    query = "王者荣耀，想要全英雄满皮，苹果微信，预算两万"
    row = dict(purpose="train", status="approved", requirement=query,
               expected=dict(game="王者荣耀", keywords=["全英雄", "全皮肤"], exclude_keywords=[]))

    def identify(text, rows, enabled=True):
        with patch.object(requirements.samples, "load", return_value=rows), \
             patch.object(model_client, "call_json", return_value=FinderFilters()) as call:
            requirements.parse_with_ai(object(), text, [], include_training_examples=enabled)
        return call.call_args.args[1]

    marker = "先判断满皮的范围"
    assert marker in identify("王者荣耀，要韩信满皮", [])
    exact = identify(query, [row])
    assert marker in exact and "历史训练样本" in exact and exact.count(query) == 1
    for text in ("和平精英", "王者或者和平精英", "只要李白满皮"):
        assert marker not in identify(text, [row])
    assert marker not in identify(query, [row], enabled=False)
    for overrides in (dict(status="rejected"), dict(status="pending"), dict(purpose="validation"),
                      dict(purpose="test"), dict(expected=dict(game="王者荣耀", keywords=["私有标注"]))):
        prompt = identify("王者荣耀，只要李白满皮", [{**row, **overrides}])
        assert marker in prompt and query not in prompt and "私有标注" not in prompt


def test_honor_of_kings_hero_skin_scope_survives_search_and_listing_wording():
    """多英雄全皮不追加整号条件，商品标题的满皮按英雄匹配，不能反推整号全皮。"""
    from app.workbench.ai_finder.matching import matches, requirement_match

    terms = [dict(game="王者荣耀", type="hero", alias=hero, canonical=hero) for hero in ("李白", "韩信")]
    query = "王者，李白和韩信都要全皮"
    with patch.object(requirements.samples, "load", return_value=[]), \
         patch.object(model_client, "call_json", return_value=FinderFilters(
             game="王者荣耀", keywords=["李白全皮", "韩信全皮"])):
        result = requirements.parse_with_ai(object(), query, terms)
    assert result.keywords == ["李白全皮", "韩信全皮"]
    item = {"title": "李白满皮 韩信全皮肤"}
    assert requirement_match(item, result, True, terms)[1] == ["游戏:王者荣耀", *result.keywords]
    single = FinderFilters(keywords=["必须:李白全皮"])
    assert matches(item, single, terms)
    for title in ("韩信满皮", "全英雄满皮", "李白  韩信满皮", "没有李白满皮"):
        assert not matches({"title": title}, single, terms)
    whole = FinderFilters(keywords=["全皮肤"])
    assert requirement_match(item, whole, True, terms)[3] == ["全皮肤"]
    assert not matches(item, single, [dict(t, game="其他游戏") for t in terms])


def test_king_replacing_all_skins_with_one_hero_preserves_other_requirements():
    """从整号全皮改为单英雄满皮时移除旧条件，保留英雄、实名、平台与预算。"""
    terms = [dict(game="王者荣耀", type="hero", alias="小乔", canonical="小乔")]
    query = "找王者，苹果Q的，原本想要全皮肤，现在只要求小乔满皮，英雄齐全，最高8700，实名必须可改。"
    guess = FinderFilters(game="王者荣耀", keywords=["全皮肤", "小乔全皮", "实名可改"], price_max=8700)
    with patch.object(model_client, "call_json", return_value=guess):
        result = requirements.parse_with_ai(None, query, terms)
    assert sorted(result.keywords) == sorted(["小乔全皮", "全英雄", "必须:实名可改"])
    assert result.platform == "苹果QQ" and result.price_max == 8700
    for other in ("现在只要求实名可改", "现在还要小乔满皮"):
        result = FinderFilters(game="王者荣耀", keywords=["全皮肤"])
        requirements.preserve_intent(result, "王者，想要全皮肤，" + other, terms)
        assert "全皮肤" in result.keywords


def test_king_hero_skin_variants_merge_within_each_direction():
    """已知英雄的满皮和全皮肤归并为全皮，保留必选或排除，不改写其他游戏和未知词。"""
    terms = [dict(game="王者荣耀", type="hero", canonical="瑶", alias="瑶瑶"),
             dict(game="王者荣耀", type="hero", canonical="小乔", alias="小乔")]
    result = FinderFilters(game="王者荣耀", keywords=["瑶满皮", "必须:瑶瑶全皮肤", "瑶全皮", "未知满皮"],
                           exclude_keywords=["小乔满皮", "小乔全皮肤"])
    requirements.preserve_intent(result, "王者，必须瑶瑶全皮肤，不要小乔满皮", terms)
    assert result.keywords == ["必须:瑶全皮", "未知满皮"]
    assert result.exclude_keywords == ["小乔全皮"]
    other = FinderFilters(game="光遇", keywords=["瑶满皮"])
    requirements.preserve_intent(other, "光遇，瑶满皮", terms)
    assert other.keywords == ["瑶满皮"]


def test_king_standalone_face_exclusion_does_not_change_warranty_or_identity():
    """王者单独说不要刷脸时仅纠正人脸排除项，人脸包赔和二次实名仍独立。"""
    result = FinderFilters(game="王者荣耀", keywords=["人脸包赔"], exclude_keywords=["人脸", "二次实名"])
    requirements.preserve_intent(result, "王者，需要人脸包赔，不要刷脸，不要二次实名", [])
    assert result.keywords == ["人脸包赔"] and result.exclude_keywords == ["二次人脸", "二次实名"]
    for game, query in (("光遇", "光遇，不要刷脸"), ("王者荣耀", "王者，不要刷脸包赔")):
        other = FinderFilters(game=game, exclude_keywords=["人脸"])
        requirements.preserve_intent(other, query, [])
        assert other.exclude_keywords == ["人脸"]


def test_king_category_counts_preserve_units_and_native_filter_meaning():
    """王者各类皮肤数量、总场次与农场下限可用于对应属性，贵族只认明确等级。"""
    from app.workbench.ai_finder import native_filters

    for word, category, count in (
        ("传说皮肤至少12款", "传说皮肤数", 12),
        ("无双皮肤至少3款", "无双皮肤数", 3),
        ("荣耀典藏至少6个", "典藏皮肤数", 6),
        ("珍品传说至少2款", "珍品传说皮肤数", 2),
        ("总场次至少3500场", "总场次", 3500),
        ("农场至少25级", "农场等级", 25),
        ("农场等级不低于18级", "农场等级", 18),
        ("典藏皮肤8款以上", "典藏皮肤数", 8),
    ):
        result = FinderFilters(game="王者荣耀", keywords=[word])
        requirements.preserve_intent(result, "王者荣耀，" + word, [])
        assert result.keywords == [f"{category}至少{count}"]
        prop = dict(display="INPUT", method="NUMBER", title=category, puid="category", type="NUMBER")
        attr = native_filters._attribute(result.keywords[0], [prop], result.game, [])
        assert attr["p_uid"] == "category" and attr["v_uid"] == f"{count}-"
    result = FinderFilters(game="王者荣耀", keywords=["贵族9级", "必须:农场至少16级"])
    requirements.preserve_intent(result, "王者贵族九级，农场必须至少16级", [])
    assert result.keywords == ["贵族等级9", "必须:农场等级至少16"]


def test_king_subcategory_counts_do_not_imply_total_or_override_preferences():
    """分类数量与整号皮肤下限独立，排除、偏好和不明确的边界不变。"""
    for total in ("", "，皮肤至少300个"):
        result = FinderFilters(game="王者荣耀", keywords=["荣耀典藏至少5个"])
        requirements.preserve_intent(result, "王者，典藏的皮肤至少5个" + total, [])
        assert result.keywords == ["典藏皮肤数至少5"] + (["皮肤至少300个"] if total else [])
    words = ["贵族至少9级", "总场次3000场", "农场最多20级", "传说皮肤偏好9款", "无双皮肤至少5款"]
    result = FinderFilters(game="王者荣耀", keywords=words, exclude_keywords=["典藏至少3个"])
    requirements.preserve_intent(result, "王者，最好无双皮肤至少5款，不要典藏至少3个", [])
    assert result.keywords == words and result.exclude_keywords == ["典藏至少3个"]
    other = FinderFilters(game="光遇", keywords=["农场至少20级"])
    requirements.preserve_intent(other, "光遇，农场至少20级", [])
    assert other.keywords == ["农场至少20级"]


def test_finder_training_bulk_import_preserves_samples_and_audits(db):
    """在已有三百条时追加七百条，按原话去重，逐条审计，超出总容量整批撤回。"""
    import pytest
    from sqlalchemy import select

    from app.core.errors import Validation
    from app.domain.foundation import AuditLog
    from app.workbench.ai_finder import samples

    def batch(start, stop):
        return samples.SampleImport(items=[
            samples.SampleIn(requirement=f"王者荣耀，预算{i}元", purpose="train",
                             expected=FinderFilters(game="王者荣耀", price_max=i))
            for i in range(start, stop)
        ])

    samples.import_samples(db, batch(1, 301), "pytest")
    original = samples.load(db)
    incoming = batch(301, 1001)
    incoming.items.extend([incoming.items[0], batch(1, 2).items[0]])
    assert samples.import_samples(db, incoming, "pytest") == {"created": 700, "skipped": 2}
    saved = samples.load(db)
    assert len(saved) == 1000 and saved[:300] == original
    assert all(row["status"] == "approved" and row["purpose"] == "train" for row in saved)
    assert samples.import_samples(db, batch(1, 1001), "pytest") == {"created": 0, "skipped": 1000}
    assert samples.MAX_SAMPLES > 1000
    with pytest.raises(Validation, match="样本数量已达上限"):
        samples.import_samples(db, batch(1001, samples.MAX_SAMPLES + 2), "pytest")
    assert samples.load(db) == saved
    audits = list(db.scalars(select(AuditLog.entity_id).where(AuditLog.entity_type == "ai_finder_sample")))
    assert len(audits) == 1000 and set(audits) == {row["id"] for row in saved}


def test_finder_release_training_merges_once_and_respects_withdrawal(db):
    """按目标游戏关联，预检只读，首发复用相同标注，重发时尊重人工撤回。"""
    from sqlalchemy import select

    from app.domain.foundation import AuditLog
    from app.settings.ai_training import samples as feedback
    from app.settings.ai_training.schemas import ReviewSample
    from app.settings.field_definitions.games.game_types import create_game_type
    from app.shared.ai.ai_training import load_training
    from app.workbench.ai_finder import release_training as release, samples

    game = create_game_type(db, name="王者荣耀", actor="pytest")
    training, corrections = release.read_batch()
    first = samples.save(db, training.items[0], "pytest")
    unrelated = samples.save(db, samples.SampleIn(requirement="其他游戏测试", expected=FinderFilters()), "pytest")
    feedback.import_samples(db, "finder", corrections.model_copy(update={"items": corrections.items[:1]}), "pytest")
    # 发布预检先于 0020，旧版审计与字典表还没有团队列。
    from sqlalchemy import text

    def check_before_0020():
        savepoint = db.begin_nested()
        try:
            db.execute(text("ALTER TABLE audit_logs RENAME COLUMN team_id TO pending_team_id"))
            db.execute(text("ALTER TABLE option_sets RENAME COLUMN team_id TO pending_team_id"))
            return release.run(db, apply=False)
        finally:
            savepoint.rollback()

    assert check_before_0020() == {"training": 999, "corrections": 82}
    assert samples.load(db) == [first, unrelated] and len(load_training(db, "finder")) == 1
    assert release.run(db, apply=True) == {"training": 999, "corrections": 82}
    rows = samples.load(db)
    assert len(rows) == 1001 and rows[:2] == [first, unrelated]
    assert sum(row["purpose"] == "train" and row["status"] == "approved" for row in rows) == 1000
    saved = load_training(db, "finder")
    assert len(saved) == 83 and all(row["game_id"] == game.id and row["status"] == "approved" for row in saved)
    feedback.change(db, "finder", saved[0]["id"], ReviewSample(version=1, status="withdrawn"), "pytest")
    assert check_before_0020() == {"already_applied": True}
    assert release.run(db, apply=True) == {"already_applied": True}
    assert load_training(db, "finder")[0]["status"] == "withdrawn"
    assert len(list(db.scalars(select(AuditLog).where(AuditLog.entity_type == "ai_finder_training_release")))) == 1


def test_finder_release_training_blocks_conflicts_and_rolls_back(db, monkeypatch):
    """纠错写入失败时整批回滚，评测样本冲突和文件损坏均禁止发布。"""
    import pytest
    from sqlalchemy import select

    from app.domain.foundation import AuditLog
    from app.settings.ai_training import samples as feedback
    from app.settings.field_definitions.games.game_types import create_game_type
    from app.workbench.ai_finder import release_training as release, samples

    create_game_type(db, name="王者荣耀", actor="pytest")
    with patch.object(feedback, "import_samples", side_effect=RuntimeError("模拟失败")):
        with pytest.raises(RuntimeError, match="模拟失败"):
            release.run(db, apply=True)
    assert not samples.load(db)
    assert not db.scalar(select(AuditLog.id).where(AuditLog.entity_type.in_(
        ["ai_finder_sample", "ai_finder_training_release"])))
    training, _ = release.read_batch()
    original = samples.save(db, training.items[0].model_copy(update={"purpose": "test"}), "pytest")
    for apply in (False, True):
        with pytest.raises(RuntimeError, match="冲突"):
            release.run(db, apply=apply)
    assert samples.load(db) == [original]
    monkeypatch.setattr(release, "SHA256", "0" * 64)
    with pytest.raises(RuntimeError, match="校验"):
        release.read_batch()


def test_finder_release_training_cli_isolates_drill_and_production(monkeypatch):
    """演练库与正式库不能互换，预检和演练均不能提交。"""
    from types import SimpleNamespace

    import pytest

    from app.workbench.ai_finder import release_training as release

    prod = "heijin_erp"
    drill = "heijin_erp_drill_" + "a" * 20
    monkeypatch.setenv("DRILL_DATABASE", drill)
    for mode, name, allowed in [("--drill", prod, False), ("--apply", drill, False),
                                ("--check", prod, True), ("--drill", drill, True), ("--apply", prod, True)]:
        monkeypatch.setattr("sys.argv", ["release_training", mode])
        settings = SimpleNamespace(is_production=True, database_url=f"postgresql://db/{name}")
        with patch.object(release, "get_settings", return_value=settings), \
             patch.object(release, "get_session_factory") as factory, patch.object(release, "run") as run:
            if not allowed:
                with pytest.raises(SystemExit):
                    release.main()
                factory.assert_not_called()
                continue
            session = factory.return_value.return_value.__enter__.return_value
            session.scalar.return_value = name
            release.main()
            run.assert_called_once_with(session, apply=mode != "--check")
            assert session.commit.called == (mode == "--apply")
            assert session.rollback.called == (mode != "--apply")
