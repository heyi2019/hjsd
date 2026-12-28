"""将找号原话解析为筛选条件，保留用户明确表达的要求。"""
from __future__ import annotations

import math
import re
from decimal import Decimal, InvalidOperation

from sqlalchemy.orm import Session

from app.workbench.ai_finder import glossary, honor_of_kings_prompt, matching, model_client, samples, training
from app.workbench.ai_finder.schemas import FinderFilters

FILTER_SYSTEM_PROMPT = """你是游戏账号选号助手。把用户的找号要求解析为 JSON，字段：
- game: 游戏名字符串（保留用户原文，如"王者荣耀"）
- platform: 平台，取值只能是 安卓QQ/安卓微信/苹果QQ/苹果微信 之一或 null
- region: 区服名字符串或 null
- price_min / price_max: 数字（元）或 null
- keywords: 账号描述中期望出现的关键词数组（如 ["皮肤多","有武则天","实名不可修改"]），最多 6 项
- exclude_keywords: 账号描述中不希望出现的关键词数组，最多 4 项
找号语境中单独说“二次”指二次人脸验证，与实名是否可改分别理解；不要二次应排除“二次人脸”，可以二次或二次无所谓表示不限制，明确提到二次实名时按原意保留。
只输出 JSON，不要解释。“全英雄全皮”拆为“全英雄”和“全皮肤”，全英雄不能简化为英雄。“全皮”表示“全皮肤”，不能简化为“皮肤”。保留“皮肤多”等模糊要求，不要自行添加数量门槛；用户明确说至少 500 个皮肤时写成“皮肤至少500个”。示例：输入"王者安卓QQ 3000以内 皮肤多 不要实名可改" → {"game":"王者荣耀","platform":"安卓QQ","region":null,"price_min":null,"price_max":3000,"keywords":["皮肤多"],"exclude_keywords":["实名可改"]}"""

_OPTIONAL_COLLECTION = r"(?:不要求|不用|无需|不需要|不必|接近|差一点)"
_COLLECTION_WORD = r"(?:全(?:部)?英雄|英雄全齐|英雄齐全|全皮(?:肤)?|全部皮肤)"
_SKIN_CATEGORY = r"(?:珍品传说|传说|无双|(?:荣耀)?典藏)"
_RANK_SHORT = {"荣耀黄金": "黄金", "秩序白银": "白银", "倔强青铜": "青铜",
               "尊贵铂金": "铂金", "永恒钻石": "钻石"}
_KING_RANKS = {"传奇王者", "荣耀王者", "至圣王者", "绝世王者", "无双王者", "非凡王者", "至尊星耀",
               "星耀", "钻石", "铂金", "黄金", "白银", "青铜"}
_COUNT_UNCERTAIN = r"不要|不想|不必|不需要|不要求|无需|排除|任一|或|最好|优先|尽量|偏好|希望|也行|不限|取消|左右|大概"
_DIGIT = "[一二三四五六七八九]"
_TENS = rf"{_DIGIT}?十{_DIGIT}?"
_HUNDREDS = rf"[一二两三四五六七八九]百(?:零{_DIGIT}|{_DIGIT}十{_DIGIT}?)?"
_CHINESE_COUNT = (rf"[一二两三四五六七八九]千(?:{_HUNDREDS}|零(?:{_TENS}|{_DIGIT}))?"
                  rf"|{_HUNDREDS}|{_TENS}|{_DIGIT}|两")
_SPOKEN_COUNT = rf"([0-9]{{1,4}}|{_CHINESE_COUNT})"
_COUNT_END = r"(?!整?(?:左右|上下|(?:及)?以上|(?:及)?以下|以内|起|打底|到|至|[~～-]|碎片))"
_EXACT_COUNT = r"(?:恰好|刚刚?好|正好|刚巧|恰巧|整整|等于|(?:一共|总共)?只有)"
_COUNT_SUFFIX = (_SPOKEN_COUNT + r"(?:[款个件套](?:整(?!套|个)|不多不少)|"
                 + rf"(?:这个数)?[，,](?:必须|要)?{_EXACT_COUNT}(?=$|[，,。；;？！?!]))"
                 + _COUNT_END)
_COUNT_NAME = r"(?:总数|总量|数量|这个数|数)?"
_SKIN_RANGE = (r"(?:有|从|在|要在)?" + _SPOKEN_COUNT + r"[套件款个]?(?:到|至|[-~～])"
               + _SPOKEN_COUNT + r"[套件款个]" + _COUNT_END)
_ACCOUNT_SCOPE = r"(?:^|[，,。；;：:、]|整号|全号|王者荣耀|王者|账号|只收|只要|想要|(?:找|拿|收|选)个)"
_TOTAL_SKINS = rf"(?:{_ACCOUNT_SCOPE}|总|整百|整十)皮肤{_COUNT_NAME}(?:就选|卡在)?"


def _preserve_quality_count(words: list[str], text: str) -> list[str]:
    """每种品质独立核对，精确数量上下限相同；同一品质多次改口不猜。"""
    text = re.sub(r"\s+", "", text)
    if re.search(_COUNT_UNCERTAIN + r"|不用|改成|改为|换成|不是|不等于", re.sub(
            r"大概(?:看看|看下|找找|瞧瞧)(?=[，,。；;]|$)", "", text)):
        return words
    # 星传说是星元款式，不参与传说皮肤计数。
    categories = re.findall(r"(?<!星)" + _SKIN_CATEGORY, text)
    stem = (rf"(?<!星)({_SKIN_CATEGORY})(?:(?:品质|档)的?)?(?:皮肤?)?{_COUNT_NAME}"
            r"(?:我?(?:只?想(?:要|看|拿|收|买)|要看|只收|只要|卡在|就选|要))?")
    for category, first, last in re.findall(stem + _SKIN_RANGE, text):
        low, high = _spoken_count(first), _spoken_count(last)
        if categories.count(category) != 1 or low > high:
            continue
        related = [w for w in words if re.fullmatch(
            rf"(?:必须:)?{category}(?:品质)?(?:皮肤?)?(?:数量|数)?(?:下限|从|至少)?{low}[套件款个]?"
            rf"(?:至|到|[-~～])(?:上限|最多)?{high}[套件款个]?", w)]
        rule = f"{category.removeprefix('荣耀')}皮肤数{low}到{high}"
        words = _merge_condition(words, related, rule)
    for category, bound, number in re.findall(
        stem + rf"[，,]?(?:就)?(?:能)?(凑够|至少|{_EXACT_COUNT})[有是要]?" + _SPOKEN_COUNT
        + r"[款个件套]" + _COUNT_END, text,
    ):
        if categories.count(category) == 1:
            words = _apply_quality_count(words, category, bound, number)
    for category, number in re.findall(stem + _COUNT_SUFFIX, text):
        if categories.count(category) == 1:
            words = _apply_quality_count(words, category, "正好", number)
    # 明示“数/数量”时可省略量词，数字后须断句，防止截取金额、阈值或区间。
    for category, number in re.findall(
        stem + r"(?<=[数量])" + _EXACT_COUNT + r"[有是要]?" + _SPOKEN_COUNT
        + r"(?=$|[，,。；;？！?!]|的(?:王者|号|账号|$))", text,
    ):
        if categories.count(category) == 1:
            words = _apply_quality_count(words, category, "正好", number)
    # 数量在品质前时须有等值信号，不能把“两件无双”推成恰好两件。
    for match in re.finditer(rf"({_EXACT_COUNT})?{_SPOKEN_COUNT}[款个件套]({_SKIN_CATEGORY})"
                             rf"(?:皮肤?)?(?!皮|肤)(不多不少)?{_COUNT_END}", text):
        exact, number, category, emphasis = match.groups()
        if (exact or emphasis) and categories.count(category) == 1:
            words = _apply_quality_count(words, category, "正好", number)
    # 只对整号计数。英雄、品质、星元等限定词后面的“皮肤”不表示总数。
    ranges = re.findall(_TOTAL_SKINS + _SKIN_RANGE, text)
    if len(ranges) == 1:
        low, high = map(_spoken_count, ranges[0])
        if low <= high:
            # 明确跟随皮肤的区间优先，不能误用同句里的预算上下限。
            related = [w for w in words if (r := matching.number_filter(w)) and r.title == "皮肤数"
                       and (r.low is not None and r.high is not None or r.low == low or r.high == high)]
            words = _merge_condition(words, related, f"皮肤数{low}到{high}")
    total = re.findall(
        _TOTAL_SKINS + r"(?:的?[，,](?:这次)?(?:只看|只要|要)?)?(?:显示|总共|一共)?"
        + _EXACT_COUNT + r"[有是]?" + _SPOKEN_COUNT
        + r"(?:[款个件套]|(?=$|[，,。；;？！?!]))" + _COUNT_END, text)
    total += re.findall(_EXACT_COUNT + r"[有是]?" + _SPOKEN_COUNT + r"[款个件套]皮肤(?!碎片)" + _COUNT_END, text)
    total += re.findall(_ACCOUNT_SCOPE + _EXACT_COUNT + r"[有是]?" + _SPOKEN_COUNT
                        + r"[款个件套]?皮(?=$|[，,。；;？！?!]|的|号)" + _COUNT_END, text)
    total += re.findall(_TOTAL_SKINS + r"(?:一共|总共)?" + _COUNT_SUFFIX, text)
    if len(total) == 1:
        words = _apply_quality_count(words, "", "正好", total[0])
    text = re.sub(r"生涯(?:总?场次|总场数)|(?:全号|整号)(?:打了|玩了)", "总场次", text)
    text = re.sub(rf"({_ACCOUNT_SCOPE})总场数", r"\1总场次", text)
    # 未写“场次”的总计必须独立成句，避免把排位或单个英雄场数当作整号数据。
    text = re.sub(r"(?:^|[，,。；;]|王者荣耀|王者)(?:总共|一共)(?=" + _EXACT_COUNT
                  + _SPOKEN_COUNT + r"[场局把])", "总场次", text)
    if text.count("总场次") == 1:
        words = _account_count(words, text, "总场次", r"总场次", r"[局把场]")
    if text.count("农场") == 1:
        words = _account_count(words, text, "农场等级", r"农场(?:等级|级别)?", "级")
    # 对计数结果的独立偏好说明不应变成额外属性，保留明确的昵称、编号和必选条件。
    digit = re.search(r"(?:^|[，,。；;])我?喜欢数字([0-9])(?=$|[，,。；;])", text)
    if (digit and text.count("数字") == 1 and not re.search(r"昵称|名字|编号|尾号|ID", text, re.I)
            and any((rule := matching.number_filter(w)) and rule.low == rule.high
                    and digit[1] in str(rule.low) for w in words)):
        words = [w for w in words if w not in {"数字" + digit[1], "喜欢数字" + digit[1]}]
    return words


def _exact_count_terms(words: list[str], stem: str, unit: str, count: int, spoken: str) -> list[str]:
    """原话已确认等值。合并模型对同一数值的写法，不把裸数量或其他条件改成等值。"""
    pattern = re.compile(
        rf"(?:必须:)?{stem}(?:(?:一共|总共)?(?:至少|最多|不超过|不少于|卡在?|{_EXACT_COUNT})?[有是要为=:：＝]?"
        rf"(?:{count}|{spoken})(?:(?:到|至|-){count})?{unit}?(?:整|不多不少|以上|以下)?)?"
    )
    return [w for w in words if pattern.fullmatch(re.sub(r"\s+", "", w))]


def _account_count(words: list[str], text: str, title: str, stem: str, unit: str) -> list[str]:
    """场次和等级只有明确的等值或区间才补齐。单独的数值不推断为门槛。"""
    number = rf"([0-9]{{1,8}}|{_CHINESE_COUNT})" if title == "总场次" else _SPOKEN_COUNT
    start = stem + r"[，,]?我?(?:想要|要|想(?:接手|入手|收|买)的)?(?:是|显示)?[，,]?"
    # “排位总场次卡八百整”与整号总场次不同，省略量词时需要明确的整号语境。
    account_matches = title == "总场次" and re.search(_ACCOUNT_SCOPE + stem, text)
    if title == "农场等级" or account_matches:
        start += r"(?:卡在?)?"
    end = unit
    if title == "农场等级" and re.search(r"农场(?:等级|级别)", text):
        end = r"(?:级|(?=$|[，,。；;？！?!]))"
    interval = re.search(start + r"(?:从|在)?" + number + unit + r"?(?:到|至|[-~～])"
                         + number + end + _COUNT_END, text)
    if interval:
        low, high = map(_spoken_count, interval.groups())
        if low > high:
            return words
        related = [w for w in words if (rule := matching.number_filter(_king_attribute(w)))
                   and (rule.title, rule.low, rule.high) == (title, low, high)]
    else:
        suffix_unit = unit + "?" if account_matches else unit
        exact = (re.search(start + _EXACT_COUNT + r"[是有]?" + number + end + r"整?" + _COUNT_END, text)
                 or re.search(start + number + suffix_unit + r"(?:整|不多不少)" + _COUNT_END, text))
        if not exact:
            return words
        low = high = _spoken_count(exact[1])
        model_stem = r"(?:总场次|总场数|生涯(?:总?场次|总场数))" if title == "总场次" else stem
        related = _exact_count_terms(words, model_stem, unit, low, exact[1])
    if not related and any(re.match(rf"(?:必须:)?{stem}", w) for w in words):
        return words
    return _merge_condition(words, related, f"{title}{low}到{high}")


def _spoken_count(number: str) -> int:
    digits = "零一二三四五六七八九"
    if "千" in number:
        thousands, rest = number.replace("两", "二").split("千")
        return digits.index(thousands) * 1000 + (_spoken_count(rest.removeprefix("零")) if rest else 0)
    if "百" in number:
        hundreds, rest = number.replace("两", "二").split("百")
        return digits.index(hundreds) * 100 + (_spoken_count(rest.removeprefix("零")) if rest else 0)
    tens, sep, ones = number.replace("两", "二").partition("十")
    if number.isdigit():
        return int(number)
    if sep:
        return digits.index(tens or "一") * 10 + digits.index(ones or "零")
    return digits.index(tens)


def _apply_quality_count(words: list[str], category: str, bound: str, number: str) -> list[str]:
    count = _spoken_count(number)
    title = category.removeprefix("荣耀") + "皮肤数"
    rule = title + (f"至少{count}" if bound in ("凑够", "至少") else f"{count}到{count}")
    if bound not in ("凑够", "至少"):
        quality = r"(?:荣耀)?典藏" if category.endswith("典藏") else category
        stem = rf"{quality}(?:(?:品质|档)的?)?(?:皮肤?)?" if category else r"(?:全号|整号)?皮(?:肤|(?=数))"
        related = _exact_count_terms(words, stem + _COUNT_NAME, "[件款个套]", count, number)
        if not category:
            related.extend(w for w in words if re.fullmatch(
                rf"(?:必须:)?(?:{_EXACT_COUNT})?(?:{count}|{number})[件款个套]?皮肤?", w))
        # 原话中这个品质只出现一次且紧跟精确数量。不能再叠加模型补出的同品质全皮要求。
        if category:
            related.extend(w for w in words if re.fullmatch(
                rf"(?:必须:)?{category}(?:全皮肤?|满皮|全套|整套)", w))
        return _merge_condition(words, related, rule)
    related = [w for w in words if re.fullmatch(
        rf"(?:必须:)?{category}(?:品质)?(?:皮肤?)?(?:数|数量)?(?:至少|正好|恰好|刚好|凑够)?有?"
        rf"(?:{count}|{number})[件款个套]?(?:以上)?", w)]
    return _merge_condition(words, related, rule)


def _merge_condition(words: list[str], related: list[str], rule: str) -> list[str]:
    """按词序归并同一条件的不同表达，保留任一表达中的必选标记。"""
    if not related:
        return words + [rule] if len(words) < 6 else words
    if any(w.startswith("必须:") for w in related):
        rule = "必须:" + rule
    return list(dict.fromkeys(rule if w in related else w for w in words))


def _preserve_match_count(result: FinderFilters, text: str) -> None:
    """显式场次量词与金额分开。仅有一次明确场次时，补全模型遗漏的边界。"""
    text = re.sub(r"\s+", "", text)
    if text.count("总场次") != 1:
        return
    match = re.search(r"总场次(?:至少|不少于|不低于|最多|不超过|不高于|至多|≥|≤)?"
                      r"(?:[0-9]{1,8}[局把场]?(?:到|至|[-~～]))?[0-9]{1,8}[局把场](?:及?以上|及?以下|以内)?", text)
    if not match:
        return
    rest = text[:match.start()] + " " + text[match.end():]
    counts = {int(n) for n in re.findall(r"[0-9]+", match[0])}
    rest = re.sub(r"[0-9]+(?=[件款个局把场级])", "", rest)
    if not re.search(r"预算|价格|价位|元|块|万|千|[kKwW]|[0-9]", rest):
        if result.price_max in counts:
            result.price_max = None
        if result.price_min in counts:
            result.price_min = None
    if re.search(_COUNT_UNCERTAIN, text) or any(w.removeprefix("必须:").startswith("总场次") for w in result.keywords):
        return
    word = _king_attribute(match[0])
    if matching.number_filter(word) and len(result.keywords) < 6:
        result.keywords.append(word)


def _king_attribute(word: str) -> str:
    """按选号站属性名归一明确等级和下限；不把裸数量、上限或区间推成下限。"""
    prefix = "必须:" if word.startswith("必须:") else ""
    term = re.sub(r"\s+", "", word.removeprefix(prefix))
    level = re.fullmatch(r"贵族(?:等级)?[Vv]?([0-9]{1,2})级?", term)
    if level and int(level[1]) <= 10:
        return f"{prefix}贵族等级{int(level[1])}"
    category = re.match(rf"({_SKIN_CATEGORY})(?:皮肤?)?(?:数量|数)?", term)
    if category:
        title = category[1].removeprefix("荣耀") + "皮肤数"
        unit = "[款个件]"
        amount = term[category.end():]
    elif term.startswith("总场次"):
        title, unit, amount = "总场次", "[局把场]", term.removeprefix("总场次")
    elif term.startswith("农场"):
        title, unit, amount = "农场等级", "级", term.removeprefix("农场").removeprefix("等级")
    else:
        return word
    minimum = re.fullmatch(rf"(?:至少|不少于|不低于|≥)(?:有|要)?([0-9]{{1,8}}){unit}?", amount)
    if not minimum:
        minimum = re.fullmatch(rf"([0-9]{{1,8}}){unit}?(?:及)?以上", amount)
    if minimum:
        return f"{prefix}{title}至少{int(minimum[1])}"
    if re.search(r"[局把件]|^下限", amount):
        span = re.sub(r"^下限|(?<=[到至])上限", "", amount)
        rule = matching.number_filter(title + re.sub(r"(?<=\d)" + unit, "", span))
        if rule and rule.high is not None:
            bound = f"最多{rule.high}" if rule.low is None else f"{rule.low}到{rule.high}"
            return prefix + title + bound
    return word


def _normalize_hero_skins(result: FinderFilters, heroes: dict[str, str]) -> None:
    """同一英雄的多种满皮写法只保留一项，必选优先，包含与排除分开。"""
    for words in (result.keywords, result.exclude_keywords):
        merged = []
        positions = {}
        for word in words:
            match = re.fullmatch(r"(必须:)?(.+?)(?:满皮|全皮肤?)", word)
            if not match or match[2] not in heroes:
                merged.append(word)
                continue
            key = heroes[match[2]] + "全皮"
            if key not in positions:
                positions[key] = len(merged)
                merged.append(key)
            if match[1]:
                merged[positions[key]] = "必须:" + key
        words[:] = merged


def _unstated_skin_forms(name: str, text: str, entries: list[dict]) -> set[str]:
    """同名普通皮的归属若只来自模型，不能额外放宽为该皮可替代指定款。"""
    return {e["hero"] + link + name for e in entries
            if e.get("game") == "王者荣耀" and e.get("type") == "skin"
            and e.get("hero") and e["hero"] not in text and (e.get("name") or e.get("canonical")) == name
            for link in ("", "的")}


def _preserve_named_series(words: list[str], text: str, series: set[str], entries: list[dict]) -> list[str]:
    """先按原话锁定已收录的整套，再区分同名的单件皮肤。"""
    if not series or _OPTIONAL_PAIR.search(text) or re.search(r"不收|不求|不想|没必要|任选|随便|其中", text):
        return words
    compact = re.sub(r"\s+", "", text)
    for name in sorted((s for s in series if s in compact), key=compact.index):
        if compact.count(name) != 1:
            continue
        before, after = compact.split(name)
        if not (re.match(r"的?(?:一?整[个套](?:系列|套系)|(?:系列|套系)?(?:全套|整套))", after)
                or (before.endswith(("整个", "整套", "集齐", "收齐")) and after.startswith(("系列", "套系")))
                or re.match(r"(?:系列|套系)(?:的?皮肤)?[，,]?(?:都要|要|得|必须)?(?:收集全|集齐|收齐|凑齐|齐全)", after)):
            continue
        related = {name + suffix for suffix in ("", "系列", "套系", "整套", "全套", "系列全套", "系列整套")}
        related.update(_unstated_skin_forms(name, text, entries))
        if not re.search(r"全皮肤?|满皮|全部皮肤", text):
            related.update(("全皮肤", "全皮", "全套", "整套", "系列全套", "系列全皮"))
        words = _merge_condition(words, [w for w in words if w.removeprefix("必须:") in related], name + "全套")
    return words


def _preserve_collection_intent(result: FinderFilters, requirement: str, entries: list[dict] | None) -> None:
    is_king = result.game in glossary.GAME_ALIASES[honor_of_kings_prompt.GAME]
    hero_names = {name: item["canonical"] for item in entries or []
                  if is_king and item.get("game") == honor_of_kings_prompt.GAME
                  and item.get("type") == "hero" and item.get("canonical")
                  for name in (item["canonical"], item.get("alias")) if name}
    if hero_names:
        _normalize_hero_skins(result, hero_names)
        named = {w.removeprefix("必须:").removesuffix("全皮") for w in result.keywords if w.endswith("全皮")}
        if (len(named) == 2 and all(h in hero_names and h in requirement for h in named)
                and len(re.findall(r"全皮", requirement)) == 1
                and re.search(r"两个都(?:给|要|得)?全皮", requirement)):
            requirement = re.sub(r"两个都(?:给|要|得)?全皮肤?", "", requirement)
            result.keywords = [w for w in result.keywords if w.removeprefix("必须:") not in matching.FULL_SKIN_TERMS]
    series = {e["canonical"][:-2] for e in entries or [] if is_king and e.get("game") == "王者荣耀"
              and e.get("type") == "term" and str(e.get("canonical") or "").endswith("全套")
              and len(e["canonical"]) > 2}
    result.keywords = _preserve_named_series(result.keywords, requirement, series, entries or [])
    mentions = list(re.finditer(r"全(?:部)?英雄|英雄全齐|英雄齐全", requirement))
    heroes = mentions[-1 if is_king else 0] if mentions else None
    full = None
    skin_count_mentioned = False
    for match in re.finditer(r"(?<!安)全皮(?:肤)?|全部皮肤", requirement):
        before = requirement[:match.start()].rstrip()
        if is_king:
            if re.match(r"\s*(?:总)?数", requirement[match.end():]):
                skin_count_mentioned = True
                continue  # “全部皮肤数”指总件数，不要求收集全部皮肤。
            # “李白和韩信都要全皮”不能额外要求整号全皮肤。
            before = re.sub(r"(?:都\s*)?(?:需要|要求|必须|得|要)$", "", before).rstrip()
            stem = re.sub(r"(?:联动|系列|套系)?的?$", "", before)
            if any(stem.endswith(name) for name in series):
                continue
        if not matching.hero_before_full_skin(before, entries):
            full = match
        if not is_king:
            break
    if skin_count_mentioned and full is None and "满皮" not in requirement:
        result.keywords = [w for w in result.keywords if w.removeprefix("必须:") not in matching.FULL_SKIN_TERMS]
    combined = set()
    if heroes and full:
        for hero in matching.FULL_HERO_TERMS:
            for skin in matching.FULL_SKIN_TERMS:
                combined.update((hero + skin, skin + hero))
    for found, condition, aliases in (
        (heroes, "全英雄", {*matching.FULL_HERO_TERMS, "英雄", "非全英雄"}),
        (full, "全皮肤", {*matching.FULL_SKIN_TERMS, "皮肤", "非全皮", "非全皮肤"}),
    ):
        if not found:
            continue
        prefix = requirement[:found.start()].rstrip()
        # 并列条件沿用前面的限定词，出现新的“要/不要”时独立判断。
        prefix = re.sub(rf"{_COLLECTION_WORD}\s*(?:和|以及|、)?$", "", prefix).rstrip()
        negative = re.search(r"(?:不要|排除|非|不是)$", prefix)
        optional = re.search(rf"{_OPTIONAL_COLLECTION}$", prefix) or (
            is_king and re.match(r"\s*(?:无所谓|不限|不要求|不限制|取消)", requirement[found.end():])
        )
        if condition == "全皮肤" and "皮肤多" not in requirement:
            aliases.add("皮肤多")
        if condition == "全皮肤" and hero_names:
            # 指定英雄取代原先的整号要求，不能连带取消全英雄等其他条件。
            revision = re.match(r"[\s，,；;。]*(?:现在只要求|现在只要|改为只要|改成只要)"
                                r"\s*([^，,；;。\s]+?)(?:满皮|全皮肤?)", requirement[found.end():])
            if revision and revision[1] in hero_names:
                optional = True
        aliases.update(combined)
        for words in (result.keywords, result.exclude_keywords):
            words[:] = [word for word in words if word.removeprefix("必须:").removesuffix("号") not in aliases]
        if not optional:
            target = result.exclude_keywords if negative else result.keywords
            target.append(condition)
    if is_king:
        # “典藏的皮肤至少5个”只约束典藏，不触发下方的整号数量补全。
        requirement = re.sub(rf"{_SKIN_CATEGORY}\s*(?:品质|这一档)?的?\s*皮肤", "分类", requirement)
        if re.search(r"(?:不要求|不用|无需|不需要|不必)\s*皮肤多|皮肤多\s*(?:无所谓|不限|不要求)", requirement):
            for words in (result.keywords, result.exclude_keywords):
                words[:] = [word for word in words if word.removeprefix("必须:") != "皮肤多"]
            requirement = requirement.replace("皮肤多", "")
        # 先移除明确撤回的旧下限，保留后文新门槛和独立偏好。
        change = re.search(
            r"皮肤(?:数量|总数|数)?\s*(?:至少|不少于|不低于)\s*(\d+)\s*个?\s*(?:这个条件)?取消"
            r"[\s，,、；;]*(?:改成|改为|换成)\s*(?:皮肤)?(?:至少|不少于|不低于)\s*(\d+)\s*个?"
            r"(?=$|[\s，,、；;。])", requirement)
        if change:
            old, new = change.groups()
            result.keywords = [k for k in result.keywords if k.removeprefix("必须:") != f"皮肤至少{old}个"]
            requirement = requirement[:change.start()] + f"皮肤至少{new}个" + requirement[change.end():]
    flexible = re.search(
        r"皮肤(?:数量|总数|数)?\s*(?:至少|不少于|不低于)\s*(\d+)\s*个?"
        r"\s*[，,、;；]\s*(也可以|也接受|最好)\s*(?:皮肤)?\s*(\d+)\s*个?\s*(?:以上|及以上)",
        requirement,
    )
    if flexible:
        first, mode, second = int(flexible.group(1)), flexible.group(2), int(flexible.group(3))
        minimum, preferred = (second, first) if mode != '最好' else (first, second)
        if preferred > minimum:
            values = {str(first), str(second)}
            result.keywords = [word for word in result.keywords
                               if not (any(re.search(rf"(?<!\d){value}(?!\d)", word) for value in values)
                                       and ("皮肤" in word or re.search(r"可接受|也可以|最好", word)))]
            result.keywords.extend([f"皮肤至少{minimum}个", f"皮肤偏好{preferred}个"])
            return
    preference = re.search(
        r"(?:最好\s*(?:有|要)?\s*皮肤\s*(\d+)\s*个?\s*(?:以上|及以上)"
        r"|皮肤\s*最好\s*(?:有|要)?\s*(\d+)\s*个?\s*(?:以上|及以上)"
        r"|最好\s*(?:有|要)?\s*(\d+)\s*个?皮肤\s*(?:以上|及以上))",
        requirement,
    )
    if preference:
        count = next(group for group in preference.groups() if group is not None)
        rest = requirement[:preference.start()] + requirement[preference.end():]
        independent_minimum = re.search(
            rf"(?:皮肤\s*(?:至少|不少于|不低于)\s*{count}(?!\d)|(?:至少|不少于|不低于)\s*{count}(?!\d)\s*个?皮肤)", rest,
        )
        if not independent_minimum:
            result.keywords = [word for word in result.keywords
                               if not ("皮肤" in word and re.search(rf"(?<!\d){count}(?!\d)", word))]
            result.keywords.append(f"皮肤偏好{count}个")
            return
    approximate = re.search(r"(?<!\d)(\d+)\s*个?皮(?:肤)?\s*(?:左右|上下)", requirement)
    if approximate:
        count = approximate.group(1)
        rest = requirement[:approximate.start()] + requirement[approximate.end():]
        if not re.search(r"(?:至少|不少于|不低于)\s*\d+\s*个?皮肤|皮肤\s*(?:至少|不少于|不低于)\s*\d+", rest):
            result.keywords = [word for word in result.keywords
                               if not ("皮肤" in word and re.search(rf"(?<!\d){count}(?!\d)", word))]
            result.keywords.append(f"皮肤{count}左右")
            return
    explicit = re.search(
        r"(?:皮肤(?:数量|总数|数)?\s*(?:至少|不少于|不低于)\s*(\d+)\s*个?"
        r"|(?:至少|不少于|不低于)\s*(\d+)\s*个?皮肤)", requirement,
    )
    if explicit and not re.search(r"(?:不要|不需要|不想要|排除)\s*$", requirement[max(0, explicit.start() - 6):explicit.start()]):
        count = explicit.group(1) or explicit.group(2)
        condition = f"皮肤至少{count}个"
        if "皮肤" in result.keywords:
            result.keywords = [condition if word == "皮肤" else word for word in result.keywords]
        elif not any(count in word and "皮肤" in word for word in result.keywords):
            result.keywords.append(condition)
        return
    if (re.search(r"皮肤(?:要|比较|较)?(?:多|丰富)", requirement)
            and not re.search(r"(?:不要|不需要|不想要|排除)\s*皮肤(?:要|比较|较)?(?:多|丰富)", requirement)):
        if "皮肤" in result.keywords:
            result.keywords = ["皮肤多" if word == "皮肤" else word for word in result.keywords]
        elif not any(re.fullmatch(r"皮肤(?:要|比较|较)?(?:多|丰富)", word) for word in result.keywords):
            result.keywords.append("皮肤多")


def _preserve_required_intent(result: FinderFilters, requirement: str, entries: list[dict] | None = None) -> None:
    """保留能够与原话直接对应的「必须」条件，避免把并列要求当成任选。"""
    clauses = []
    for part in re.split(r"[，,；;。]", requirement.lower()):
        if re.fullmatch(r"\s*实名\s*(?:可|可以)\s*(?:改|修改)\s*就行\s*", part):
            clauses.append(re.sub(r"\s*就行\s*$", "", part).strip())
            continue
        if '必须' not in part or re.search(r"不必(?:须)?|无需|或|任一|任选", part):
            continue
        clause = re.split(r"最好|优先|但", part, maxsplit=1)[0]
        clauses.append(clause.replace('必须', '', 1))
    for index, word in enumerate(result.keywords):
        if word.startswith('必须:'):
            continue
        if any(form in clause for clause in clauses for form in matching.keyword_forms(word, entries) if len(form) >= 2):
            result.keywords[index] = f'必须:{word}'


def _skin_ordering(word: str, text: str) -> str | None:
    """识别“越多越好”等相对偏好，不凭空设定总量或品质门槛。"""
    match = re.fullmatch(rf"({_SKIN_CATEGORY})?皮肤(?:总数|数量|数)?(?:更?多|越多越好)?", word.removeprefix("必须:"))
    if not match:
        return None
    for clause in re.split(r"[，,。；;]", text):
        if ("皮肤" in clause and "多" in clause and (not match[1] or match[1] in clause)
                and re.search(r"越多|更多|优先|最好|偏好|尽量|排前面", clause)
                and not re.search(r"不想|不要|不必|不需要|无所谓", clause)):
            return (match[1] or "") + "皮肤多"
    return None


def _keep_asset_before_preference(result: FinderFilters, text: str) -> None:
    if len(result.keywords) < 2 or re.search(r"或|任选|任一|二选一|也行|都行|可有可无", text):
        return
    ranking = [_skin_ordering(word, text) for word in result.keywords]
    if not any(ranking):
        return
    concrete = [w for w, order in zip(result.keywords, ranking) if not order]
    if len(concrete) != 1 or matching.number_filter(concrete[0]) or concrete[0] in matching.COLLECTION_TERMS:
        return
    asset = concrete[0].removeprefix("必须:")
    if re.search(rf"(?:最好|优先|希望|偏好|可选)(?:有|带)?{re.escape(asset)}", text):
        return
    result.keywords = list(dict.fromkeys(order or "必须:" + asset for order in ranking))


def explicit_preferences(filters: FinderFilters, text: str, entries: list[dict]) -> list[str]:
    """只放宽原话明确标为偏好的关键词。保留手改必选、数量门槛及全收集约束。"""
    if filters.game != "王者荣耀":
        return []
    clauses = [re.sub(r"\s+", "", part.lower()) for part in re.split(r"[，,；;。！]", text)]
    result = []
    for word in dict.fromkeys(filters.keywords):
        if _skin_ordering(word, text) == word or re.fullmatch(r"皮肤偏好\s*\d+\s*个?", word):
            result.append(word)
            continue
        if (word.startswith("必须:") or word in matching.COLLECTION_TERMS
                or matching.skin_minimum(word) is not None or matching.skin_range(word) is not None):
            continue
        forms = [re.escape(f) for f in matching.keyword_forms(word, entries) if f]
        if not forms:
            continue
        term = "(?:" + "|".join(forms) + ")"
        marker = r"(?:最好|优先|尽量|希望|偏好)"
        mentions = [part for part in clauses if re.search(term, part)]
        if mentions and all(re.search(rf"(?:{marker}(?:能有|有|要|带)?{term}|{term}{marker}(?:有)?)$", part)
                            and not re.search(r"必须|一定|不要|排除|不希望|不优先|不偏好", part) for part in mentions):
            result.append(word)
    return result


def _preserve_face_intent(result: FinderFilters, requirement: str) -> None:
    parts = re.split(r"[，,；;。]", requirement)
    identity = "，".join(p for p in parts if "实名" in p or "二次改" in p)
    used = (r"二次实名(?:机会|次数)?(?:已经|已)?(?:不可用|用完|用尽|耗尽|失效)|"
            r"(?:不能|不可|无法)再二次实名")
    if (result.game in glossary.GAME_ALIASES[honor_of_kings_prompt.GAME]
            and re.search(used, identity)
            and not re.search(r"不用|不必|不要|无需|不需要|不要求|排除|无所谓|不限|也行|也可以|"
                              r"最好|优先|偏好|任选|或", identity)):
        # 二次实名指修改实名的机会；仅在用户没有另提刷脸条件时移除模型误加的人脸限制。
        replace = {"二次实名", "可二次实名", "不可二次实名", "实名可改", "实名不可改", "实名可修改", "实名不可修改"}
        # 模型也会直接使用买家的表述，不能让同一状态同时算作命中和未命中。
        replace.update(word.removeprefix("必须:") for word in result.keywords + result.exclude_keywords
                       if re.fullmatch(used, word.removeprefix("必须:")))
        if not re.search(r"刷脸|人脸|二次", requirement.replace("二次实名", "")):
            replace.update(("二次", "二次人脸", "二次人脸验证"))
        required = any(w.startswith("必须:") and w.removeprefix("必须:") in replace for w in result.keywords)
        result.keywords = [w for w in result.keywords if w.removeprefix("必须:") not in replace]
        result.keywords.append("必须:实名不可改" if required else "实名不可改")
        result.exclude_keywords = [w for w in result.exclude_keywords if w not in replace]
    if (result.game in glossary.GAME_ALIASES[honor_of_kings_prompt.GAME]
            and re.search(r"还(?:有|剩|可以|能)(?:一次|1次)?二次实名|(?:能|(?:得|要|必须)可以)二次实名(?!不可|已用)|"
                          r"(?:能|可以)二次改(?:成自己的)?实名|"
                          r"实名[，,\s]*(?:还|得)?(?:能|可以)二次改(?!价)", identity)
            and not re.search(r"不用|不必|不要|不需要|无所谓|不限|不要求|(?<!有)没有|不能|不可", identity)):
        result.keywords = list(dict.fromkeys(
            word.replace("二次实名", "实名可改") if word.removeprefix("必须:") == "二次实名" else word
            for word in result.keywords
        ))
    if result.game in glossary.GAME_ALIASES[honor_of_kings_prompt.GAME] and any(
        part.strip() == "不要刷脸" for part in parts
    ):
        result.exclude_keywords = list(dict.fromkeys(
            "二次人脸" if word in ("人脸", "刷脸") else word for word in result.exclude_keywords
        ))
    relaxed = r"\s*(?:(?:可以|能接受)\s*二次(?:人脸(?:验证)?)?|二次(?:人脸(?:验证)?)?\s*无所谓)\s*"
    has_relaxed = any(re.fullmatch(relaxed, part) for part in parts)
    other_face_condition = any('二次' in part and '二次实名' not in part and not re.fullmatch(relaxed, part)
                               for part in parts)
    if has_relaxed and not other_face_condition:
        for field in ('keywords', 'exclude_keywords'):
            values = getattr(result, field)
            setattr(result, field, [word for word in values if word not in ('二次', '二次人脸', '二次人脸验证')])
    if '二次实名' in requirement:
        return
    for field in ('keywords', 'exclude_keywords'):
        values = getattr(result, field)
        setattr(result, field, ['二次人脸' if word in ('二次', '二次人脸验证') else word for word in values])
    if not has_relaxed and any(re.fullmatch(r"\s*(?:不要|排除|不接受)\s*二次(?:人脸(?:验证)?)?\s*", part)
                               for part in parts):
        result.keywords = [word for word in result.keywords if word.removeprefix("必须:") != "二次人脸"]
        if "二次人脸" not in result.exclude_keywords:
            result.exclude_keywords.append("二次人脸")


def _validate_ai_filters(payload: dict) -> FinderFilters:
    """模型输出的预算必须可用于实际筛选，否则交由调用层重试。"""
    if any(isinstance(payload.get(key), bool) for key in ("price_min", "price_max")):
        raise ValueError("预算不能是布尔值")
    filters = FinderFilters.model_validate(payload)
    amounts = (filters.price_min, filters.price_max)
    if any(value is not None and (not math.isfinite(value) or value < 0) for value in amounts):
        raise ValueError("预算必须是非负且有限的金额")
    if filters.price_min is not None and filters.price_max is not None and filters.price_min > filters.price_max:
        raise ValueError("预算下限不能超过上限")
    return filters


def parse_with_ai(db: Session, requirement: str, entries: list[dict] | None = None, *, include_training_examples: bool = True) -> FinderFilters | None:
    """调用所选模型 解析要求；失败返回 None 由调用方降级。"""
    rows = []
    reference = training.TrainingReference()
    if include_training_examples and db is not None:
        rows = samples.load(db)
        reference = training.references(db, requirement, entries or [], rows)
    guide = ""
    max_tokens = model_client.DEFAULT_MAX_TOKENS
    if reference.game == honor_of_kings_prompt.GAME:
        entries = glossary.scope_entries(entries or [], reference.game)
        guide = honor_of_kings_prompt.guide(rows, requirement)
        max_tokens = honor_of_kings_prompt.MAX_TOKENS
    parts = (FILTER_SYSTEM_PROMPT, glossary.prompt_hint(entries or [], requirement), reference.prompt, guide)
    system_prompt = "\n\n".join(part for part in parts if part)
    result = model_client.call_json(
        db, model_client.mask_personal(system_prompt), model_client.mask_personal(requirement),
        max_tokens=max_tokens, validate=_validate_ai_filters,
    )
    if not isinstance(result, FinderFilters):
        return None
    learned = reference.apply(result)
    if learned:
        entries = (entries or []) + learned
    _preserve_constraints(result, requirement)
    preserve_intent(result, requirement, entries)
    return result


def _preserve_hero_and_skin(result: FinderFilters, text: str, entries: list[dict]) -> None:
    """只处理明确并列的英雄和皮肤。‘小乔的天鹅之梦’仅限定归属。"""
    if result.game not in glossary.GAME_ALIASES["王者荣耀"] or not re.search(r"[和+＋、]|以及", text):
        return
    assets = {}
    for entry in entries:
        if (entry.get("game") == "王者荣耀" and entry.get("type") in {"hero", "skin"}
                and entry.get("canonical")):
            for label in (entry["canonical"], entry.get("alias")):
                if label:
                    assets[label] = (entry["type"], entry["canonical"])
    for clause in re.split(r"[,，；;。]", text):
        if re.search(r"不|无|排除|或|任选|最好|希望|优先|尽量|偏好|可选", clause):
            continue
        compact = _PLATFORM.sub("", re.sub(r"\s+", "", clause))
        parts = re.split(r"和|[+＋、]|以及", compact)
        if len(parts) != 2:
            continue
        names = [re.sub(r"^(?:王者荣耀|王者|必须|要|有|带|想|需要|英雄|皮肤|还|也)+", "", p) for p in parts]
        if any(n not in assets for n in names) or {assets[n][0] for n in names} != {"hero", "skin"}:
            continue
        requested = [assets[n][1] for n in names]
        if any(assets.get(w, ("", w))[1] in requested for w in result.exclude_keywords):
            continue
        result.keywords = [w for w in result.keywords
                           if assets.get(w.removeprefix("必须:"), ("", ""))[1] not in requested
                           and w.removeprefix("必须:") not in (clause.strip(), compact)]
        result.keywords.extend("必须:" + w for w in requested)


_OPTIONAL_PAIR = re.compile(
    r"或|任选|任挑|任一|任意|随便一个|二选一|只要一[个件款套]|有一[个件款套]就|都行|也行|均可|都可以|也可以|最好|希望|优先|偏好|"
    r"尽量|无所谓|不用|无需|不必|不要|不想|不需要|不要求|不配|不加|不带|排除|可有可无|可选")


def _named_skin_pair(names: set[str], text: str, entries: list[dict], words: list[str],
                     heroes: dict[str, str]) -> list[str]:
    """只收紧原话点名的两款皮肤，区分英雄归属与另外要求解锁英雄。"""
    if len(words) < 2 or _OPTIONAL_PAIR.search(text):
        return words
    if not names and "星元" in text:
        stars = set(matching.star_aliases(entries).values())
        names = {w.removeprefix("必须:") for w in words} & stars
    if len(names) != 2:
        return words
    text = re.sub(r"[\s·•-]", "", text)
    forms = {re.sub(r"[\s·•-]", "", name): name for name in names}
    # 同名皮肤和星元的标准词包含英雄名，必须连同归属一起确认，不能只看款式。
    for form in forms:
        if form not in text:
            for alias, hero in heroes.items():
                if form.startswith(hero) and len(form) > len(hero):
                    text = re.sub(re.escape(alias) + r"(?:的|有|星元)?" + re.escape(form[len(hero):]),
                                  lambda _: form, text)
    if len(forms) != 2 or any(not name or text.count(name) != 1 for name in forms):
        return words
    left, right = sorted(forms, key=text.index)
    first_end = text.index(left) + len(left)
    second = text.index(right)
    between = text[first_end:second]
    prefix, suffix = text[:text.index(left)], text[second + len(right):]
    # 已经核实两款各出现一次，描述整对的短语可以在列举之前或之后。
    paired = len(words) == 2 and not re.search(r"不同号|不一起|不在一起|不买|不收|分开收", text) and (
        re.search(r"(?:一起收|一次拿到这两[个件款]|(?:这俩|两[套款件])[^，,。]{0,4}皮肤?一块的)[^，,。0-9]{0,9}[，,]?$", prefix)
        or re.match(r"(?:也要)?[，,]?(?:两[款件套项])?(?:同号|有一起的|都买了|一起收|(?:得|要)?能?轮换)", suffix)
        or (not between and re.match(r"[，,][^，,。]{1,12}一人一件", suffix)))
    if not paired and not re.search(r"和|跟|与|及|加|配|搭|另|还有|[还又也]带|也[得要]|[+＋、，,]", between):
        return words
    owners = {}
    for form, name in forms.items():
        candidates = {e["hero"] for e in entries if e.get("game") == "王者荣耀" and e.get("type") == "skin"
                      and e.get("hero") and name in (e.get("canonical"), e.get("alias"))}
        if len(candidates) == 1:
            owners[form] = next(iter(candidates))
    # “甲要有A，乙要有B”里的甲、乙仅是归属。独立出现或明确必须有的英雄仍保留。
    requested = {form for form, hero in owners.items()
                 if re.search(re.escape(hero) + r"(?:[要得]?[有带]|要)" + re.escape(form), text)}
    parallel = len(requested) == 2 and re.search(r"[要得]", text)
    if not parallel:
        link = re.fullmatch(r"[，,]?(?:外加|再加|加上?|[+＋]|再?配|搭上?|还有|[还又也]带着?|另(?:外)?要|"
                            r"也[得要]能?[拿收买]得?到)(.*?)的?", between)
        joined = link and (not link[1] or heroes.get(link[1], link[1]) == owners.get(right))
        together = re.match(r"[，,]?这?两[款套件](?:联名|联动|限定|皮肤?)*(?:都想(?:入手|收|拿|买)|凑(?:在|到)?一(?:起|块))", suffix)
        if not (paired or joined or together or re.search(r"双皮|两[套件款]轮着玩|(?:收齐|凑齐)[^，。；,;]{0,8}$", prefix)
                or re.match(r"[，,]?(?:凑齐|收齐|都解锁|一起筛|在一块儿?|都齐|齐的|(?:必须)?同时带|"
                            r"(?:在)?同(?:一个)?号|两[个位](?:角色|英雄)分别(?:得|要)有|都是星元[，,]?凑一个号|"
                            r"俩[^，。；]{0,10}一起收)"
                            r"(?!预算|价格|[0-9])", suffix)):
            return words
        # 同名款的标准词已包含英雄；其他款若明确给出归属，不允许与资料库相反。
        for form, owner in owners.items():
            preceding = text[:text.index(form)].removesuffix("的")
            stated = max((a for a in heroes if preceding.endswith(a)), key=len, default="")
            if not form.startswith(owner) and stated and heroes[stated] != owner:
                return words
    # 模型也可能为归属英雄加上“必须”。原话另外要求英雄可玩时才保留独立条件。
    if not re.search(r"解锁|能玩|能用|开通|本体|英雄(?:也|都|和|跟|必须|要)|英雄[，,]", text):
        owners_only = {owner for form, owner in owners.items()
                       if text.count(owner) == 1 and (form in requested or form.startswith(owner) or re.search(
                           re.escape(owner) + r"的?" + re.escape(form), text))}
        words = [w for w in words if w.removeprefix("必须:") not in owners_only]
    if text.count("星传说") == 1 and re.search(r"(?:^|[，,。]|要)双星传说[，,]", text):
        words = [w for w in words if not re.fullmatch(r"(?:必须:)?星传说(?:至少2[个套款件]?)?", w)]
    return ["必须:" + w if w in names else w for w in words]


def _explicit_star_owner(words: list[str], text: str, aliases: dict[str, str], heroes: dict[str, str],
                         entries: list[dict]) -> list[str]:
    """款式没有独立简称时，只有原话中的英雄和星元款式同时对应资料库才合并。"""
    if "星元" not in text or _OPTIONAL_PAIR.search(text):
        return words
    query = matching.star_key(text)
    candidates = {}
    names = set(aliases.values())
    for alias, hero in heroes.items():
        if not alias or alias not in query:
            continue
        for name in names:
            if not name.startswith(hero) or name == hero:
                continue
            short = name[len(hero):]
            style = matching.star_key(short)
            if style not in query or query.count(style) != 1:
                continue
            owner = re.escape(alias) + "的?"
            if (re.search(owner + r"星元(?:皮肤)?(?:找|来|收|要|带|有|选)?(?:一个|个|一款|款|的)?[-·]?"
                          + re.escape(style), query)
                    or re.search(owner + re.escape(style) + "星元", query)):
                candidates[name] = (hero, short)
    if len(candidates) != 1:
        return words
    name, (hero, short) = next(iter(candidates.items()))
    if aliases.get(matching.star_key(short)) == name:
        return words
    related = {short, name, short + "星元", "星元-" + short, "星元皮肤", "星元"}
    related.update(_unstated_skin_forms(short, text, entries))
    for alias, canonical in heroes.items():
        if canonical == hero:
            related.update((alias + "星元", alias + "星元皮肤", alias + short, alias + "星元" + short,
                            alias + "的" + short))
            if not re.search(r"英雄|解锁|能玩|能用|单独|也要|开了", text):
                related.add(alias)
    return _merge_condition(words, [w for w in words if w.removeprefix("必须:") in related], name)


def _named_star_conditions(words: list[str], entries: list[dict], text: str, heroes: dict[str, str]) -> list[str]:
    """星元款式的分类与所属英雄不构成可替代该款式的查询分支。"""
    if (len(words) < 2 and "星元" not in text) or re.search(
            r"或|任选|二选一|也行|最好|优先|不要|不用|另(?:外)?(?:带|有|要|一)", text):
        return words
    aliases = matching.star_aliases(entries)
    words = _explicit_star_owner(words, text, aliases, heroes, entries)
    choices = {}
    for raw in words:
        name = matching.resolve_star(raw.removeprefix("必须:"), aliases)
        if name and matching.star_key(name) in aliases:
            choices[raw] = name
    if not choices:
        return words
    generic = {"星元", "星元皮肤"}
    mandatory = len(choices) == 1 and any("必须:" + label in words for label in generic)
    owners = set()
    if not re.search(r"解锁|能玩|能用|英雄|单独|也要|还要|同时|开了", text):
        for e in entries:
            hero = e.get("canonical")
            if (e.get("game") == "王者荣耀" and e.get("type") == "hero" and hero
                    and any(n.startswith(hero) for n in choices.values())):
                owners.update((hero, e.get("alias")))
    result = []
    for raw in words:
        if raw.removeprefix("必须:") in generic or raw in owners:
            continue
        if mandatory and raw in choices and not raw.startswith("必须:"):
            raw = "必须:" + raw
        result.append(raw)
    return result


def _hero_pair(words: list[str], heroes: dict[str, str], text: str) -> list[str]:
    if ("本命" in words and len(words) == 3 and "两个本命" in text and "本命标签" not in text
            and not _OPTIONAL_PAIR.search(text) and all(w == "本命" or w.endswith("全皮") for w in words)):
        full = [w.removeprefix("必须:") for w in words if w != "本命"]
        if all(w[:-2] in heroes and re.search(re.escape(w[:-2]) + r"(?:所有皮肤齐|全皮也?集齐)", text)
               for w in full):
            return ["必须:" + w for w in full]
    if len(words) != 2 or _OPTIONAL_PAIR.search(text):
        return words
    terms = [w.removeprefix("必须:") for w in words]
    owners = [w.removesuffix("全皮") for w in terms]
    if len(set(owners)) != 2 or not all(h in heroes for h in owners):
        return words
    forms = ["(?:" + "|".join(re.escape(a) for a, h in heroes.items() if h == heroes[o]) + ")" for o in owners]
    if (owners == terms and re.search(r"一起解锁|两[个人]都选上", text)
            and not re.search(r"不一起|未解锁|没解锁|皮肤", text) and all(re.search(form, text) for form in forms)):
        return ["必须:" + w for w in terms]
    for left, right in (forms, reversed(forms)):
        pair = left + r"[+＋、和跟与]" + right
        if "皮" not in text and re.search("英雄" + pair + "全开", text):
            return ["必须:" + h for h in owners]
        if ((owners == terms and re.search(left + "带" + right, text))
                or (all(w.endswith("全皮") for w in terms)
                    and (re.search("双(?:满皮|全皮)" + pair, text)
                         or re.search(pair + r"两(?:个人|位英雄)的?(?:全部|所有)皮肤(?:一次|一起)?收全", text)))):
            return ["必须:" + w for w in terms]
    return words


def _rank_forms(rank: str) -> set[str]:
    """资料库的至尊星耀和原站星耀同档，保留已有的标准词显示。"""
    if rank in ("星耀", "至尊星耀"):
        return {"星耀", "至尊星耀"}
    return {rank} | {full for full, short in _RANK_SHORT.items() if short == rank}


def _current_season_rank(name: str, text: str) -> str:
    season = r"(?:当前|本|这(?:个)?|现)赛季"
    match = re.fullmatch(season + r"的?(?:段位|排位)?(.+?)(?:段位?|排位)?", name)
    if not match:
        return name
    text = re.sub(r"(?:预算|价格|价位|区服|平台)(?:不限|无所谓)", "", text)
    if (not re.search(season, text) or _OPTIONAL_PAIR.search(text)
            or re.search(r"历史|最高(?:段位|排位|打到|达到)|(?:赛季|排位|段位)最高|曾经|"
                         r"(?:[上下]|(?<!当)前)个?赛季|以上|以下|起步|左右|不限", text)):
        return name
    rank = _RANK_SHORT.get(match[1], match[1])
    if rank in _KING_RANKS and any(re.search(re.escape(alias) + r"(?!皮|币|宝箱|抽|到|至|起)", text)
                                    for alias in _rank_forms(rank)):
        return rank
    return name


def _catalog_conditions(words: list[str], entries: list[dict], requirement: str) -> list[str]:
    """按现有王者资料区分系列全套和单英雄全皮，忽略模型补上的游戏名。"""
    labels: dict[str, set[str]] = {}
    hero_names = {}
    shared = {}
    shared_styles = set()
    compact = re.sub(r"[\s·•-]", "", requirement)
    for e in entries:
        if e.get("game") == "王者荣耀" and e.get("canonical") and e.get("type") in {"hero", "skin", "term"}:
            labels.setdefault(e.get("type"), set()).update((e["canonical"], e.get("alias") or ""))
            if e["type"] == "hero":
                hero_names[e.get("alias") or e["canonical"]] = hero_names[e["canonical"]] = e["canonical"]
            elif (e["type"] == "skin" and e.get("name") and e.get("hero")
                  and e["canonical"] == e["hero"] + e["name"] and e["name"] in compact):
                shared_styles.add((e["hero"], e["name"]))
                if re.search(re.escape(e["hero"]) + "的?" + re.escape(e["name"]), compact):
                    shared.setdefault(e["name"], set()).add(e["canonical"])
    terms, heroes, skins = (labels.get(key, set()) for key in ("term", "hero", "skin"))
    ranks = _KING_RANKS
    values = []
    for raw in words:
        word = raw.removeprefix("必须:")
        name = re.sub(r"[（(]王者荣耀[）)]$", "", word)
        if (name in ("王者", "王者段位", "段位王者")
                and re.search(r"(?<!最高)(?<!历史)段位(?:刚好|正好|恰好)?(?:是|为|要)?王者(?!荣耀|以上|以下|起)", requirement)
                and not re.search(r"不要|不限|或者|无所谓|最好|历史最高", requirement)):
            word = name = "段位王者"
        rank = _current_season_rank(name, compact).removeprefix("段位").removesuffix("段位")
        if rank in ranks or rank in _RANK_SHORT:
            name = _RANK_SHORT.get(rank, rank)
        if name in heroes or name in skins or name in terms or name in ranks:
            word = name
        badge = re.fullmatch(r"(.+?)的?([大小]国标)|([大小]国标)的?(.+)", name)
        if badge and (owner := badge[1] or badge[4]) in hero_names:
            word = (badge[2] or badge[3]) + hero_names[owner]
        if len(shared.get(word, ())) == 1 and not _OPTIONAL_PAIR.search(requirement):
            word = next(iter(shared[word]))
        full = re.fullmatch(r"(.+?)(?:联动|系列|套系)?(?:全皮肤?|满皮|整套|全套)", word)
        if full and full[1] not in heroes and full[1] + "全套" in terms:
            word = full[1] + "全套"
        values.append(("必须:" if raw.startswith("必须:") else "") + word)
    # 同名款只在原话明确从该英雄的国标继续筛皮肤时借用归属。保留直接点名的另一英雄。
    if len(values) == 2 and "国标" in compact and not _OPTIONAL_PAIR.search(compact):
        for index, raw in enumerate(values):
            style = raw.removeprefix("必须:")
            badge = values[1 - index].removeprefix("必须:")
            mark = re.fullmatch(r"[大小]国标(.+)", badge)
            if style in shared or not mark:
                continue
            owner = mark[1]
            if (owner, style) in shared_styles and _joint_badge_pair([badge, owner + style], compact):
                values[index] = ("必须:" if raw.startswith("必须:") else "") + owner + style
    named = {w.removeprefix("必须:") for w in values}
    categories = {"稀有英雄"} if named & heroes else set()
    if named & heroes and re.search(r"英雄挺多[，,]我?只(?:需要|要)", compact):
        categories.add("英雄多")
    # “老号打过几千把”以场次为准，明确要求号龄或老号标签时保留原意。
    if ("老号" in values and "必须:老号" not in values and requirement.count("老号") == 1
            and re.search(r"老号(?:打过|玩过|打了|玩了)", requirement)
            and not re.search(r"年|月|号龄|注册|必须|只要|不要|一定|排除", requirement)
            and any((rule := matching.number_filter(w)) and rule.title == "总场次" for w in values)):
        categories.add("老号")
    if named & ranks and "排位赛" not in requirement:
        categories.add("排位赛")
    if (len(named) > 1 and requirement.count("上分") == 1 and "上分标签" not in requirement
            and re.search(r"上分用|用来上分|拿来上分|(?:买|收|入|找|挑)(?:一个|个)?王者(?:荣耀)?(?:的?号)?上分(?=[，,。；;\s]|$)",
                          requirement)):
        categories.add("上分")
    if named & skins:
        categories.update(("法师", "辅助", "射手", "刺客", "战士", "坦克", "游走", "热门皮肤", "稀有皮肤"))
        if len(named & skins) == 1 and len(named - categories) == 2 and not _OPTIONAL_PAIR.search(compact):
            skin = next(iter(named & skins))
            owners = {e["hero"] for e in entries if e.get("game") == "王者荣耀" and e.get("type") == "skin"
                      and e.get("hero") and skin in (e.get("alias"), e.get("canonical"))}
            if len(owners) == 1:
                owner = next(iter(owners))
                forms = {owner} | {a for a, h in hero_names.items() if h == owner}
                hero = "(?:" + "|".join(map(re.escape, forms)) + ")"
                style = re.escape(re.sub(r"[\s·•-]", "", skin))
                if (owner in values and re.search(r"(?:是玩|要玩|买号用)" + hero + r"的?[，,](?:皮肤我?就挑|带着|[她他]的)"
                                                 + style, compact)):
                    categories.add(owner)
                if (re.search(hero + "的?" + style, compact)
                        and not re.search(r"另|还要|再要|同时|以上|至少|数量|[两二三四五六七八九十\d][套件个款]", compact)):
                    for label in ("星传说", "联名限定", "战令限定", "战令"):
                        if label in values and compact.count(label) == 1:
                            categories.add(label)
        if len(named & skins) == 2 and not re.search(r"分路要求|标签|主玩|熟练度|战力", requirement):
            categories.update(("中单", "中路", "打野", "发育路", "对抗路", "边路"))
        if (requirement.count("本命") == 1
                and re.search(r"(?:法师|辅助|射手|刺客|战士|坦克|游走|打野)本命[，,。；;]", requirement)):
            categories.add("本命")
        if "星传说" in values and requirement.count("星传说") == 1:
            for skin in named & skins:
                if skin and (m := re.search(re.escape(skin) + r"那[款套件]([^，,。；;]{1,6})的星传说", requirement)):
                    owner = {e["hero"] for e in entries if e.get("game") == "王者荣耀" and e.get("type") == "skin"
                             and skin in (e.get("canonical"), e.get("alias")) and e.get("hero")}
                    if any(e.get("game") == "王者荣耀" and e.get("type") == "hero"
                           and e.get("canonical") in owner and m[1] in (e.get("alias"), e.get("canonical"))
                           for e in entries):
                        categories.add("星传说")
        if ("内测限定" in values and requirement.count("内测限定") == 1
                and any(e.get("game") == "王者荣耀" and e.get("type") == "skin"
                        and e.get("canonical") in named and e.get("hero")
                        and "内测限定" + e["hero"] + (e.get("name") or e["canonical"]) in requirement
                        for e in entries)):
            categories.add("内测限定")
    kept = list(dict.fromkeys(w for w in values if w.removeprefix("必须:") not in categories))
    kept = _named_star_conditions(kept, entries, requirement, hero_names)
    kept = _hero_pair(kept, hero_names, compact)
    return _named_skin_pair(named & skins, requirement, entries, kept, hero_names)


def preserve_intent(result: FinderFilters, requirement: str, entries: list[dict] | None) -> None:
    """保留明确表达的关键条件，模型解析和游戏确认后的降级搜索共用。"""
    _preserve_collection_intent(result, requirement, entries)
    _preserve_face_intent(result, requirement)
    _preserve_required_intent(result, requirement, entries)
    _preserve_hero_and_skin(result, requirement, entries or [])
    if result.game in glossary.GAME_ALIASES[honor_of_kings_prompt.GAME]:
        _preserve_match_count(result, requirement)
        result.keywords = _catalog_conditions(result.keywords, entries or [], requirement)
        result.keywords = _preserve_quality_count(result.keywords, requirement)
        _keep_asset_before_preference(result, requirement)
        preferences = explicit_preferences(result, requirement, entries or []) if re.search(
            r"最好|优先|尽量|希望|偏好", requirement) else ()
        result.keywords = [word if word in preferences else _king_attribute(word) for word in result.keywords]


def _vip_and_rank(words: list[str], text: str) -> bool:
    """贵族等级与点名的段位或英雄国标同时出现时才收紧，不从游戏名猜段位。"""
    if len(words) != 2 or re.search(r"无需|不要求|不要|排除|不必|不用|不需要|以上|以下|至少|至多|起步|[~～-]", text):
        return False
    terms = [w.removeprefix("必须:") for w in words]
    for index, term in enumerate(terms):
        level = re.fullmatch(r"(?:[vV]|贵族(?:等级)?)(10|[0-9])级?", term)
        if not level:
            continue
        chinese = "零一二三四五六七八九十"[int(level[1])]
        mentions = re.findall(r"(?:[vV]|贵(?:族(?:等级)?)?)\s*([0-9零一二三四五六七八九十]+)"
                              r"(?![0-9零一二三四五六七八九十百千万]|\s*(?:元|块|[kKwW]))级?", text)
        if (len(mentions) != 1 or mentions[0] not in (level[1], chinese)
                or re.search(r"[0-9零一二三四五六七八九十]级?\s*(?:起|到|至)", text)):
            return False
        other = terms[1 - index]
        badge = re.fullmatch(r"([大小]国标)(.+)", other)
        if badge:
            return badge[1] in text and badge[2] in text
        return other in _KING_RANKS and other in text and bool(re.search(r"段位|排位", text))
    return False


def _joint_badge_pair(words: list[str], text: str) -> bool:
    """只绑定原话里明确并列的国标和另一项，双标允许共用大小类别。"""
    if len(words) != 2 or "国标" not in text or _OPTIONAL_PAIR.search(text):
        return False
    terms = [w.removeprefix("必须:") for w in words]
    badges = [re.fullmatch(r"([大小]国标)(.+)", w) for w in terms]
    if not any(badges) or terms[0] == terms[1]:
        return False
    text = re.sub(r"[\s·•-]", "", text)
    first, second = badges
    if first and second and first[1] == second[1] and first[1] in text:
        if (re.search(r"(?:双|两个)" + first[1] + r"|各有一个|各一个", text)
                and all(b[2] in text for b in badges)):
            return True
    for index, badge in enumerate(badges):
        if badge:
            text = re.sub(re.escape(badge[2]) + r"[的有带]?" + badge[1], lambda _: badge[0], text)
            # 同一英雄的国标和同名皮肤可共用一次英雄名，其他英雄的款式不能借用归属。
            other = terms[1 - index]
            if other.startswith(badge[2]) and other != badge[2]:
                style = re.escape(other[len(badge[2]):])
                if re.search(re.escape(badge[0]) + r"(?:的号?)?[，,]?(?:再|接着|然后)(?:选|筛|挑|找)出?(?:带有?|有)"
                             r"(?:[他她]的|" + re.escape(badge[2]) + r"的?)?" + style + r"(?=的|皮肤|[，,。？！]|$)", text):
                    return True
    a, b = (re.escape(re.sub(r"[\s·•-]", "", w)) for w in terms)
    for left, right in ((a, b), (b, a)):
        # 对第一批结果继续筛选，限于点名英雄，不能把“有某英雄的皮肤”误作英雄已解锁。
        if re.search(left + r"(?:的号)?[，,]?(?:再|然后|接着)(?:从中)?(?:把|筛出|挑出|选出)"
                     r"(?:带有?|有|解锁了?|开通了?)" + right + r"(?:这个英雄|英雄)?的"
                     r"(?:挑出|筛出|选出|留下|号)", text):
            return True
        if re.search(left + r"(?:要有|得有)?[，,]?(?:再配|搭上|外加|加上?|[+＋]|和|跟|配)?"
                     r"(?:[他她](?:自己)?的?|[他她]那[款套件])?" + right + r"(?:皮肤)?也(?:得|要)带", text):
            return True
        if re.search(left + r"[，,]?(?:再配|搭上|外加|加上?|[+＋]|和|跟|配)"
                     r"(?:[他她](?:自己)?的?|[他她]那[款套件])?" + right, text):
            return True
    return False


def joint_requirements(filters: FinderFilters, text: str) -> bool:
    """只在自然语言有并列要求时收紧任选条件，不改变员工手动勾选的含义。"""
    if filters.game != "王者荣耀" or len(filters.keywords) < 2:
        return False
    text = re.sub(r"(?:预算|价格|价位|区服|平台)\s*(?:不限|无所谓)", "", text)
    if re.search(r"或|任选|任一|随便一个|二选一|都行|都可以|也行|最好|希望|尽量|偏好|优先|无所谓|不限", text):
        return False
    if re.search(r"(?:不用|不必|不需要|无需|不要求)(?:都|同时|一起)", text):
        return False
    if len(filters.keywords) == 2 and "天幕" in text and not _OPTIONAL_PAIR.search(text):
        items = [re.sub(r"^(?:天幕|小兵)-?|天幕$", "", w.removeprefix("必须:")) for w in filters.keywords]
        if all(item and item in text for item in items) and re.search(r"凑在一起|一起收", text):
            return True
    if _vip_and_rank(filters.keywords, text) or _joint_badge_pair(filters.keywords, text):
        return True
    if len(filters.keywords) == 2:
        terms = {w.removeprefix("必须:") for w in filters.keywords}
        if re.search(r"(?:满足|符合)(?:这|以上)?两[条点]", text):
            return not (_OPTIONAL_PAIR.search(text) or re.search(r"之一|其中|中的一|随便一|一条就", text))
        if "人脸包赔" in terms and (ranks := terms & _KING_RANKS):
            if _OPTIONAL_PAIR.search(text) or re.search(r"历史|曾经|最高段位|以上|以下", text):
                return False
            names = _rank_forms(next(iter(ranks)))
            if "人脸包赔" in text and re.search(r"(?:段位|排位)(?:目前|现在|当前)?[又也还]?(?:[在是为]|[就只]?选)?"
                                             r"(?:" + "|".join(names) + ")", text):
                return True
    if len(filters.keywords) == 2 and not re.search(r"排除|不要|不需要|无需|可有可无|不要求", text):
        terms = {w.removeprefix("必须:") for w in filters.keywords}
        if "实名可改" in terms and re.search(r"能换实名的以后[，,]?再找|实名能再改\s*带", text):
            return True
        level = re.search(r"[Vv](10|\d)(?:号上需要解锁|顺带要)", text)
        if level and {f"V{level[1]}", f"贵族等级{level[1]}"} & terms:
            return True
    if len(filters.keywords) == 2 and not re.search(r"不要|不用|不必|不需要|不要求|无需|排除|不想|可有可无", text):
        a, b = (w.removeprefix("必须:") for w in filters.keywords)
        if a != b and a.endswith("全套") and b.endswith("全套"):
            compact = re.sub(r"\s+", "", text)
            if any(x + link + y in compact for x, y in ((a, b), (b, a)) for link in ("搭上", "外加")):
                return True
    if (len(filters.keywords) == 2 and all(w.endswith(("全皮", "全皮肤", "满皮")) for w in filters.keywords)
            and re.search(r"两[位个](?:英雄|法师|辅助|射手|刺客|战士|坦克|游走|打野)(?:的)?"
                          r"(?:皮肤(?:集满|集齐|收齐)|(?:集满|集齐|收齐)皮肤)", text)):
        return not re.search(r"不|无需|排除|只要一个", text)
    if len(filters.keywords) == 2 and "加上" in text and not re.search(r"不|无需|排除|可有可无", text):
        # 连接词两侧都必须出现具体条件，不能将另加预算误当成要求两款皮肤。
        left, _, right = re.sub(r"[\s的]", "", text).partition("加上")
        a, b = (w.removeprefix("必须:") for w in filters.keywords)
        if (a in left and b in right) or (b in left and a in right):
            return True
    if re.search(r"而且|也[得要]能[用玩]|要再有|另一个要求是|要配成套|两[张款个]天幕分别是|满足这(?:两[个项]|俩)|"
                 r"凑齐这(?:俩|两[件款个])|这两[件款个](?:要|得)?凑齐|都(?:满皮|全皮)|(?:两[件款]|一对)情侣皮", text):
        # 另起一句的排除条件不撤销两个正向条件。
        joined = re.sub(r"(?:^|[，,；;。])\s*(?:不要|排除)(?:二次(?:人脸)?|刷脸|实名可改)(?=[，,；;。]|$)", "", text)
        return not re.search(r"不要求|不需要|不用|无需|不必|不要|排除|不想|不配|可有可无", joined)
    if re.search(r"既[^。；;]+(?:又|也)|还得|还要|也要有|也得有|并且|同时|凑一对|缺一(?:不可|不行)|一个都不能少|"
                 r"都(?:要|得|在|有|带|需要|必须|满足|符合|集齐|凑满皮|凑齐)|一起(?:有|带)|两[个款]都|这俩英雄|一块儿?带", text):
        return True
    # 实名和包赔是独立的安全要求，不能用其他资产替代。
    security = {"实名可改", "实名不可改", "可二次实名", "不可二次实名", "人脸包赔"}
    return (any(w.removeprefix("必须:") in security for w in filters.keywords)
            and bool(re.search(r"实名|包赔", text)) and "要" in text)


_PLATFORM = re.compile(r"(安卓|苹果)\s*(QQ|微信|Q(?![a-z]))", re.IGNORECASE)


def _platform_name(match: re.Match) -> str:
    return match[1] + ("微信" if match[2] == "微信" else "QQ")


def _unqualified(match: re.Match) -> bool:
    before = match.string[:match.start()].rstrip()
    after = match.string[match.end():].lstrip()
    return not (re.search(r"(?:不要|排除|不想要?|不需要|不用|不|非|除了?|或是?|或者|最好|优先|不限|可接受)$", before)
                or re.match(r"左右|上下|浮动|可放宽|优先|最好|不限|都行|均可|也可|也行|无所谓|除外|或", after))


def _preserve_constraints(result: FinderFilters, text: str) -> None:
    """单一、明确的硬条件以当前原话为准，含否定、选项或模糊数量时不猜。"""
    platforms = list(_PLATFORM.finditer(text))
    if len(platforms) == 1 and _unqualified(platforms[0]):
        result.platform = _platform_name(platforms[0])
    if result.game in glossary.GAME_ALIASES[honor_of_kings_prompt.GAME]:
        # 只接受有金额单位的明确改价，避免把后面的皮肤数量或区号当作预算。
        revision = re.search(
            r"(?:现在只看|改成|改为|改看)\s*(?:价格|预算)?\s*\d+(?:\.\d+)?(?:万|元|块)?"
            r"\s*(?:至|到|[-~～])\s*\d+(?:\.\d+)?(?:万元?|元|块)", text)
        if revision and _budget(text[:revision.start()])[2]:
            text = text[revision.start():]
    low, high, amount = _budget(text)
    if not amount or not _unqualified(amount):
        return
    before, after = text[:amount.start()].rstrip(), text[amount.end():].lstrip()
    # 规则只能读懂部分数字写法。不能把 3千、3k、1万5 或 3,500 截断后覆盖模型。
    if (re.search(r"(?:数量|皮肤数?量?|英雄数?|段位|等级|\d[,，.]|[-~～])$", before)
            or re.match(r"[\d百千wWkK.%折万]|[,，]\d|[-~～]|[到至]\s*\d", after)):
        return
    if re.search(r"预算|价格|以内|以下|之内|放宽", before + " " + after):
        return
    if any(v is not None and not math.isfinite(v) for v in (low, high)):
        return
    if low is not None and high is not None:
        # 原话明确给了两端时保留整个有效区间，包括恰好同价的情况。
        if low <= high:
            result.price_min, result.price_max = low, high
        return
    if low is not None:
        result.price_min = low
        # 反向边界等于下限同样无意义（「预算不低于3000」不能被锁成恰好3000）。
        if result.price_max is not None and result.price_max <= low:
            result.price_max = None
    if high is not None:
        result.price_max = high
        # 反向边界等于上限同样无意义（「3000以内」不能被锁成恰好3000）。
        if result.price_min is not None and result.price_min >= high:
            result.price_min = None


def _budget(text: str) -> tuple[float | None, float | None, re.Match | None]:
    price_min: float | None = None
    price_max: float | None = None
    # 只识别带明确预算标记且写全单位的中文金额，避免把“三千五”截成“三千”。
    chinese = re.search(r"预算\s*([一二两三四五六七八九万千百]+)(?:元|块)?(?:以内|以下|之内)?(?=$|[\s，,。；;])", text)
    if chinese and re.fullmatch(r"(?:[一二两三四五六七八九]万)?(?:[一二两三四五六七八九]千)?(?:[一二两三四五六七八九]百)?", chinese[1]):
        units = {"万": 10000, "千": 1000, "百": 100}
        digits = "零一二三四五六七八九"
        amount = sum(digits.index(digit) * units[unit] for digit, unit in re.findall(r"(.)(.)", chinese[1].replace("两", "二")))
        return None, amount, chinese
    price_range = re.search(
        r"(?:预算|价格)\s*(?P<low>\d+(?:\.\d+)?)\s*(?P<low_unit>万(?:元|块)?|元|块)?"
        r"\s*(?:到|至|[-~～])\s*(?P<high>\d+(?:\.\d+)?)\s*(?P<high_unit>万(?:元|块)?|元|块)?",
        text,
    )
    if not price_range:
        price_range = re.search(
            r"(?<![\d.])(?P<low>\d+(?:\.\d+)?)\s*(?P<low_unit>万(?:元|块)?|元|块)?"
            r"\s*(?:到|至|[-~～])\s*(?P<high>\d+(?:\.\d+)?)\s*(?P<high_unit>万(?:元|块)?|元|块)",
            text,
        )
    if price_range:
        low = Decimal(price_range.group("low"))
        high = Decimal(price_range.group("high"))
        low_unit = price_range.group("low_unit") or ""
        high_unit = price_range.group("high_unit") or ""
        # “1到2万”共用单位；“5000到1万”则保留前者为元。
        if low_unit.startswith("万") or (not low_unit and high_unit.startswith("万") and low <= high):
            low *= 10000
        if high_unit.startswith("万"):
            high *= 10000
        price_min, price_max = float(low), float(high)
    bound = None if price_range else re.search(
        r"(?:预算|价格)\s*(?P<operator>不超过|不高于|不低于|至少)\s*"
        r"(?P<amount>\d+(?:\.\d+)?)\s*(?P<unit>万(?:元|块)?|元|块)?",
        text,
    )
    if bound:
        value = Decimal(bound.group("amount"))
        if (bound.group("unit") or "").startswith("万"):
            value *= 10000
        if bound.group("operator") in ("不低于", "至少"):
            price_min = float(value)
        else:
            price_max = float(value)
    minimum = None if price_range or bound else re.search(
        r"(?:(?:预算|价格)\s*(?P<labelled>\d+(?:\.\d+)?)\s*(?P<labelled_unit>万(?:元|块)?|元|块)?"
        r"|(?P<amount>\d+(?:\.\d+)?)\s*(?P<unit>万(?:元|块)?|元|块))\s*(?:以上|起)",
        text,
    )
    if minimum:
        value = Decimal(minimum.group("labelled") or minimum.group("amount"))
        if (minimum.group("labelled_unit") or minimum.group("unit") or "").startswith("万"):
            value *= 10000
        price_min = float(value)
    match = None if price_range or bound or minimum else re.search(
        r"(?:预算\s*(?P<budget>\d+(?:\.\d+)?)\s*(?P<budget_unit>万(?:元|块)?|元|块)?\s*(?:以内|以下|之内)?"
        r"|(?P<limit>\d+(?:\.\d+)?)\s*(?P<limit_unit>万(?:元|块)?|元|块)?\s*(?:以内|以下|之内|预算))",
        text,
    )
    if match:
        try:
            value = Decimal(match.group("budget") or match.group("limit"))
            if (match.group("budget_unit") or match.group("limit_unit") or "").startswith("万"):
                value *= 10000
            price_max = float(value)
        except InvalidOperation:
            price_max = None
    return price_min, price_max, price_range or bound or minimum or match


def parse_fallback(requirement: str) -> FinderFilters:
    """无 AI 时尽量保留明确的游戏、预算、平台和正反向关键词。"""
    text = requirement.strip()
    price_min, price_max, amount = _budget(text)
    if amount:
        text = text[:amount.start()] + " " + text[amount.end():]
    platform = None
    platform_match = _PLATFORM.search(text)
    if platform_match:
        platform = _platform_name(platform_match)
        text = text[:platform_match.start()] + " " + text[platform_match.end():]
    game = None
    for name, aliases in glossary.GAME_ALIASES.items():
        found = next((alias for alias in aliases if alias in text), None)
        if found:
            game = name
            text = text.replace(found, " ", 1)
            break

    keywords: list[str] = []
    excluded: list[str] = []
    negative = False
    for part in re.split(r"[，,、；;\s]+|和|以及", text):
        part = part.strip()
        if not part:
            continue
        # “不要求全皮”没有排除含义，避免把“不要”切出后留下“求全皮”。
        part = re.sub(rf"^{_OPTIONAL_COLLECTION}(?={_COLLECTION_WORD})", "", part)
        if part.startswith(("不要", "排除")):
            negative = True
            part = part[2:]
        elif part.startswith(("需要", "必须")):
            negative = False
            part = part[2:]
        elif part.startswith("要"):
            negative = False
            part = part[1:]
        if part:
            (excluded if negative else keywords).append(part)
    return FinderFilters(game=game, platform=platform, region=None, price_min=price_min,
                         price_max=price_max, keywords=keywords[:6], exclude_keywords=excluded[:4])
