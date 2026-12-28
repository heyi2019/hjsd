"""AI 找号商品条件核验与排序。"""
from __future__ import annotations

import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from app.workbench.ai_finder import glossary
from app.workbench.ai_finder.schemas import CollectionEvidence, FinderFilters, FinderItem, FinderMatch, FinderVerificationIn, PropertyPair


FULL_HERO_TERMS = ("全英雄", "全部英雄", "英雄全齐", "英雄齐全")
FULL_SKIN_TERMS = ("全皮", "全皮肤", "全部皮肤")
COLLECTION_TERMS = FULL_SKIN_TERMS + FULL_HERO_TERMS


def collection_evidence(groups: list, properties: list[PropertyPair], description: str) -> list[CollectionEvidence]:
    """图鉴总量随商品变化。只比较同一分组的拥有量与总量，基础属性冲突时不下结论。"""
    result = []
    for name, terms in (("英雄", FULL_HERO_TERMS), ("皮肤", FULL_SKIN_TERMS)):
        rows = [g for g in groups if isinstance(g, dict) and g.get("title") == name and g.get("countType") == "ALL"]
        if len(rows) != 1:
            continue
        counts = [str(rows[0].get(key)).strip() for key in ("hasNum", "total")]
        if not all(re.fullmatch(r"[0-9]{1,8}", value) for value in counts):
            continue
        owned, total = map(int, counts)
        if total == 0 or owned > total:
            continue
        reported = {int(pair.value) for pair in properties
                    if pair.name.strip() in (name + "数", name + "数量", name + "总数")
                    and re.fullmatch(r"[0-9]{1,8}", pair.value.strip())}
        # 部分商品只在描述中列总数，不能把典藏皮肤数等子类当作全部皮肤。
        reported.update(int(value) for value in re.findall(
            rf"(?:^|[^\u3400-\u9fff]){name}(?:数量|总数|数)\s*[:：]\s*([0-9]{{1,8}})(?!\d)", description,
        ))
        complete = None if reported - {owned} else owned == total
        result.append(CollectionEvidence(name=name, owned=owned, total=total, complete=complete, terms=list(terms)))
    return result


def keyword_forms(keyword: str, entries: list[dict] | None = None) -> list[str]:
    """把"皮肤多/段位高/皮肤丰富"还原为可字面匹配的核心词，并按游戏资料库双向扩展。"""
    value = keyword.strip().lower()
    if not value:
        return []
    if value in FULL_HERO_TERMS:
        return list(FULL_HERO_TERMS)
    if value in FULL_SKIN_TERMS:
        return list(FULL_SKIN_TERMS)
    forms = [value]
    for prefix in ("拥有", "带有", "有", "带"):
        if value.startswith(prefix) and len(value) > len(prefix):
            forms.append(value[len(prefix):])
            break
    for suffix in ("多", "高", "丰富", "好", "高段位", "以上"):
        if value.endswith(suffix) and len(value) > len(suffix):
            forms.append(value[:-len(suffix)])
    # 游戏资料库：瑶瑶→瑶、天鹅→天鹅之梦；反向也扩展，确保标准词输入能命中简称描述。
    for form in list(forms):
        forms.extend(glossary.expand_term(form, entries or []))
    # 只扩展完整的英雄条件，不能把“满皮”单独当作整号或其他英雄的证据。
    if value.endswith("全皮") and any(
        item.get("game") == "王者荣耀" and item.get("type") == "hero" and item.get("canonical") == value[:-2]
        for item in entries or []
    ):
        forms.append(value[:-2] + "满皮")
    return list(dict.fromkeys(forms))


def skin_count(haystack: str) -> int | None:
    counts = {int(match.group(1)) for pattern in (
        r"(?<!传说)(?<!无双)(?<!典藏)(?<!史诗)(?<!勇者)皮肤(?:数量|总数|数)\s*[:：]?\s*(\d+)",
        r"(?<![\d.])(\d+)\s*(?:个)?皮肤(?!数|碎片)",
    ) for match in re.finditer(pattern, haystack)
        if not re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没)\s*$", haystack[max(0, match.start() - 6):match.start()])}
    return next(iter(counts)) if len(counts) == 1 else None


def skin_minimum(keyword: str) -> int | None:
    count_requirement = (re.fullmatch(r"皮肤(?:数量|总数|数)?\s*(?:至少|不少于|不低于|≥)\s*(\d+)\s*个?", keyword.strip())
                         or re.fullmatch(r"(?:至少|不少于|不低于|≥)\s*(\d+)\s*个?皮肤", keyword.strip())
                         or re.fullmatch(r"(\d+)\s*个?皮肤(?:以上|及以上)", keyword.strip()))
    return int(count_requirement.group(1)) if count_requirement else None


def skin_range(keyword: str) -> tuple[int, int] | None:
    """皮肤数量区间，如「皮肤350到400个」→ (350, 400)；非区间或上下颠倒时返回 None。"""
    match = re.fullmatch(r"皮肤(?:数量|总数|数)?\s*(\d+)\s*(?:到|至|[-~～])\s*(\d+)\s*个?", keyword.strip())
    if not match:
        return None
    low, high = int(match.group(1)), int(match.group(2))
    return (low, high) if low <= high else None


@dataclass(frozen=True)
class NumberFilter:
    title: str
    low: int | None
    high: int | None

    def accepts(self, n: int) -> bool:
        return (self.low is None or n >= self.low) and (self.high is None or n <= self.high)

    def site_value(self) -> str:
        return f"{self.low if self.low is not None else ''}-{self.high if self.high is not None else ''}"


def star_name(word: str) -> str | None:
    """识别星元前后缀，保留具体英雄和款式，避免误认星元宝等泛称。"""
    match = re.fullmatch(r"(.+?)星元(?:皮肤)?|星元[-·](.+)", word)
    return (match[1] or match[2]).strip() if match else None


def star_key(text: str) -> str:
    """星元同款写法可忽略空格，间隔点和连字符可能区分两个原站编号。"""
    return re.sub(r"\s+", "", text).casefold()


def star_aliases(entries: list[dict]) -> dict[str, str]:
    """只收录资料库标记为星元的道具，简称须能唯一还原带英雄的全名。"""
    items = [r for r in entries if r.get("game") in ("王者荣耀", None, "")
             and r.get("type") == "item" and r.get("canonical") and r.get("alias")]
    names = {r["canonical"] for r in items if r["alias"].startswith("星元-")}
    aliases = {star_key(n): n for n in names}
    ambiguous = set()
    for row in items:
        name = row["canonical"]
        if name in names:
            key = star_key(row["alias"])
            if aliases.setdefault(key, name) != name:
                ambiguous.add(key)
    return {k: v for k, v in aliases.items() if k not in ambiguous}


def resolve_star(word: str, aliases: dict[str, str]) -> str | None:
    direct = aliases.get(star_key(word))
    if direct:
        return direct
    name = star_name(word)
    return aliases.get(star_key(name), name) if name else None


def number_filter(keyword: str, game: str | None = "王者荣耀") -> NumberFilter | None:
    """原站查询、列表和详情共用同一种数量边界。裸数字和偏好不作为硬门槛。"""
    word = keyword.removeprefix("必须:").strip()
    minimum = skin_minimum(word)
    if minimum is not None:
        return NumberFilter("皮肤数", minimum, None)
    bounds = skin_range(word)
    if bounds:
        return NumberFilter("皮肤数", *bounds)
    if game != "王者荣耀":
        return None
    group = re.match(r"(?:(珍品传说|传说|无双|(?:荣耀)?典藏)(?:皮肤)?(?:数量|数)?|"
                     r"皮肤(?:数量|总数|数)?|总场次|农场(?:等级)?)", word)
    if not group:
        return None
    title = (group[1].removeprefix("荣耀") + "皮肤数" if group[1] else
             "农场等级" if group[0].startswith("农场") else "总场次" if group[0] == "总场次" else "皮肤数")
    unit = {"总场次": "场", "农场等级": "级"}.get(title, "[个款]")
    value = re.sub(r"\s+", "", word[group.end():])
    amount = rf"([0-9]{{1,8}}){unit}?"
    lower = re.fullmatch(r"(?:至少|不少于|不低于|≥)" + amount, value) or re.fullmatch(amount + r"(?:及)?以上", value)
    if lower:
        return NumberFilter(title, int(lower[1]), None)
    upper = (re.fullmatch(r"(?:最多|不超过|不高于|至多|≤)" + amount, value)
             or re.fullmatch(amount + r"(?:(?:及)?以下|以内)", value))
    if upper:
        return NumberFilter(title, None, int(upper[1]))
    interval = re.fullmatch(amount + r"(?:到|至|[-~～])" + amount, value)
    if interval and int(interval[1]) <= int(interval[2]):
        return NumberFilter(title, int(interval[1]), int(interval[2]))
    return None


def _face_status(haystack: str) -> bool | None:
    subject = r"二次(?!实名|记录|人脸记录)(?:人脸(?:验证)?)?(?!记录)"
    negative_pattern = rf"(?:无需|不需要|无须|没有|无){subject}"
    negative = bool(re.search(negative_pattern, haystack))
    positive = bool(re.search(rf"(?:需要|有|要){subject}", re.sub(negative_pattern, '', haystack)))
    return None if positive == negative else positive


def hero_before_full_skin(prefix: str, entries: list[dict] | None) -> bool:
    heroes = {str(item.get(key) or "").strip().lower() for item in entries or []
              if item.get("type") == "hero" for key in ("alias", "canonical")}
    return any(hero and prefix.removesuffix("的").rstrip().endswith(hero) for hero in heroes)


def _account_skin_claim(prefix: str, suffix: str) -> bool:
    """商品常列出词库外的「英雄名全皮」或「全皮英雄名」，不能据此确认整号。"""
    if re.search(r"[\u3400-\u9fff]$", prefix) and not prefix.endswith((
        "王者", "王者荣耀", "账号", "整号", "全号", "全英雄", "全部英雄", "英雄齐全",
        "英雄全齐", "安卓", "苹果", "微信", "国服", "拥有", "集齐",
    )):
        return False
    return not re.match(r"[\u3400-\u9fff]", suffix) or suffix.startswith((
        "号", "账号", "全英雄", "全部英雄", "英雄齐全", "英雄全齐", "已集齐", "齐全",
    ))


def _collection_status(text: str, keyword: str, entries: list[dict] | None) -> bool | None:
    """只认明确的齐全声明，数量、限免和单英雄全皮均不能证明齐全。"""
    heroes = keyword in FULL_HERO_TERMS
    pattern = r"全(?:部)?英雄|英雄(?:全齐|齐全)" if heroes else r"(?<!安)全皮(?:肤)?|全部皮肤|皮肤全齐"
    states: set[bool] = set()
    if heroes and re.search(r"英雄不(?:齐)?全|英雄未集齐|(?:缺|(?<!至)少|差)\s*[一二两三四五六七八九十几\d]+\s*(?:个|位)?英雄", text):
        states.add(False)
    for match in re.finditer(pattern, text):
        prefix = text[:match.start()].rstrip()
        suffix = text[match.end():].lstrip()
        if not heroes and hero_before_full_skin(prefix, entries):
            continue
        if re.search(r"(?:非|不是|不算|没有|未达|无|差\s*[一二两三四五六七八九十几\d]+\s*[款个套位]?(?:就|到|才)?)$", prefix):
            states.add(False)
        elif not re.search(r"(?:接近|近乎|近|准|伪|几乎|快|基本|接近于|限免|试用|体验)$", prefix) and not re.match(r"碎片|体验|试用|限免|免费体验", suffix):
            if heroes or _account_skin_claim(text[:match.start()], text[match.end():]):
                states.add(True)
    return states.pop() if len(states) == 1 else None


def _keyword_present(haystack: str, keyword: str, entries: list[dict] | None = None,
                     *, native: bool = False, game: str | None = None) -> bool | None:
    """判断可核实条件；模糊要求或缺少数量时返回 None。"""
    keyword = keyword.removeprefix('必须:')
    if keyword.strip() in COLLECTION_TERMS:
        return _collection_status(haystack, keyword.strip(), entries)
    if keyword.strip() == '二次人脸':
        return _face_status(haystack)
    if keyword.strip() in ('实名可改', '实名可以改', '实名可修改', '实名可以修改'):
        positive = bool(re.search(r"实名\s*[:：]?\s*(?:可以|可|支持)\s*(?:修改|更改|改)", haystack))
        negative = bool(re.search(r"实名\s*[:：]?\s*(?:不可以|不可|不能|无法|不支持|禁止)\s*(?:修改|更改|改)", haystack))
        return None if positive == negative else positive
    if re.fullmatch(r"皮肤\s*\d+\s*个?\s*(?:左右|上下)", keyword.strip()):
        return None
    if re.fullmatch(r"(?:皮肤|段位|装备|英雄)(?:要|比较|较)?(?:多|高|丰富|好)", keyword.strip()):
        return None
    preference = re.fullmatch(r"皮肤偏好\s*(\d+)\s*个?", keyword.strip())
    rule = NumberFilter("皮肤数", int(preference[1]), None) if preference else number_filter(keyword, game)
    if rule:
        if rule.title != "皮肤数":
            return None  # 品质、场次和农场需读详情，不能靠列表文字猜测。
        count = skin_count(haystack)
        return rule.accepts(count) if count is not None else None
    if game == "王者荣耀" and re.fullmatch(r"[大小]国标.+", keyword):
        return None if native or keyword in haystack else False
    mentioned = False
    for form in keyword_forms(keyword, entries):
        for match in re.finditer(re.escape(form), haystack):
            mentioned = True
            prefix = haystack[max(0, match.start() - 6):match.start()]
            if not re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没|不支持)\s*$", prefix):
                return True
    # 商品摘要常缺属性。原站已按该项筛选时保留候选，明确否认仍视为不满足。
    return None if native and not mentioned else False


def _explicitly_absent(haystack: str, keyword: str, entries: list[dict] | None = None) -> bool:
    """仅在商品明确否认该条件时，认为排除条件已核实。"""
    if keyword.strip() in COLLECTION_TERMS:
        return _keyword_present(haystack, keyword, entries) is False
    if keyword.strip() == '二次人脸':
        return _face_status(haystack) is False
    for form in keyword_forms(keyword, entries):
        for match in re.finditer(re.escape(form), haystack):
            prefix = haystack[max(0, match.start() - 6):match.start()]
            if re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没|不支持)\s*$", prefix):
                return True
    return False


def matches(item: dict, filters: FinderFilters,
            entries: list[dict] | None = None, *, native: frozenset[str] = frozenset()) -> bool:
    title = str(item.get("title") or "")
    desc = str(item.get("sub_title") or "")
    haystack = f"{title} {desc}".lower()
    if filters.platform and filters.platform.lower() not in haystack:
        return False
    if filters.region and filters.region.lower() not in haystack:
        return False
    price = item.get("price")
    try:
        amount = Decimal(str(price))
    except (InvalidOperation, TypeError):
        amount = None
    if amount is not None and not amount.is_finite():
        amount = None
    if amount is None and (filters.price_min is not None or filters.price_max is not None):
        return False
    if amount is not None:
        if filters.price_min is not None and amount < Decimal(str(filters.price_min)):
            return False
        if filters.price_max is not None and amount > Decimal(str(filters.price_max)):
            return False
    if filters.keywords:
        # 期望关键词按「任一命中」：用户说"皮肤多"时描述里是"皮肤数: 780"，
        # 要求全部字面命中会误杀。命中数在排序阶段进一步拉开差距。
        hits = [_keyword_present(haystack, keyword, entries, native=keyword in native, game=filters.game)
                for keyword in filters.keywords]
        if any((keyword.startswith('必须:') or keyword in COLLECTION_TERMS
                or number_filter(keyword, filters.game)) and hit is False
               for keyword, hit in zip(filters.keywords, hits)):
            return False
        required_hits = [hit for keyword, hit in zip(filters.keywords, hits)
                         if not re.fullmatch(r"皮肤偏好\s*\d+\s*个?", keyword.strip())]
        if required_hits and not any(hit is not False for hit in required_hits):
            return False
    for keyword in filters.exclude_keywords:
        if _keyword_present(haystack, keyword, entries) is True:
            return False
    return True


def _score(matched: list[str], missed: list[str], unverified: list[str]) -> int | None:
    if unverified:
        return None
    total = len(matched) + len(missed)
    return round(len(matched) * 100 / total) if total else 100


def verify_conditions(conditions: FinderVerificationIn | FinderItem, evidence: dict[str, bool | None]) -> FinderMatch:
    """只更新详情覆盖的条件，保留其余列表证据。"""
    matched: list[str] = []
    missed: list[str] = []
    unverified: list[str] = []
    for labels, original in (
        (conditions.matched_conditions, matched),
        (conditions.missed_conditions, missed),
        (conditions.unverified_conditions, unverified),
    ):
        for label in labels:
            excluded = label.startswith("排除:")
            term = label.removeprefix("排除:" if excluded else "必须:").strip()
            if term not in evidence:
                original.append(label)
            elif evidence[term] is None:
                unverified.append(label)
            elif evidence[term] != excluded:
                matched.append(label)
            else:
                missed.append(label)
    return FinderMatch(
        match_score=_score(matched, missed, unverified), matched_conditions=matched,
        missed_conditions=missed, unverified_conditions=unverified,
    )


def requirement_match(item: dict, filters: FinderFilters, game_resolved: bool,
                      entries: list[dict] | None = None, *, native: frozenset[str] = frozenset()) -> tuple[int | None, list[str], list[str], list[str]]:
    """返回命中度、命中项、未满足项和待核实项；待核实时不计算百分比。"""
    title = str(item.get("title") or "")
    desc = str(item.get("sub_title") or "")
    haystack = f"{title} {desc}".lower()
    matched: list[str] = []
    missed: list[str] = []
    unverified: list[str] = []

    if filters.game:
        if game_resolved:
            matched.append(f"游戏:{filters.game}")
        else:
            missed.append(f"游戏:{filters.game}")
    if filters.platform:
        label = f"平台:{filters.platform}"
        (matched if filters.platform.lower() in haystack else missed).append(label)
    if filters.region:
        label = f"区服:{filters.region}"
        (matched if filters.region.lower() in haystack else missed).append(label)

    try:
        amount = Decimal(str(item.get("price")))
    except (InvalidOperation, TypeError):
        amount = None
    if amount is not None and not amount.is_finite():
        amount = None
    if filters.price_min is not None:
        label = f"价格≥{filters.price_min:g}"
        (matched if amount is not None and amount >= Decimal(str(filters.price_min)) else missed).append(label)
    if filters.price_max is not None:
        label = f"价格≤{filters.price_max:g}"
        (matched if amount is not None and amount <= Decimal(str(filters.price_max)) else missed).append(label)

    for keyword in filters.keywords:
        hit = _keyword_present(haystack, keyword, entries, native=keyword in native, game=filters.game)
        (unverified if hit is None else matched if hit else missed).append(keyword)
    for keyword in filters.exclude_keywords:
        hit = _keyword_present(haystack, keyword, entries)
        if hit is True:
            missed.append(f"排除:{keyword}")
        elif hit is False and _explicitly_absent(haystack, keyword, entries):
            matched.append(f"排除:{keyword}")
        else:
            unverified.append(f"排除:{keyword}")

    return _score(matched, missed, unverified), matched, missed, unverified


def rank_key(item: dict, filters: FinderFilters, game_resolved: bool,
             entries: list[dict] | None = None, *, native: frozenset[str] = frozenset()) -> tuple:
    """要求命中度越高越靠前；其次按价格从低到高。"""
    score, matched, _, unverified = requirement_match(item, filters, game_resolved, entries, native=native)
    try:
        price = Decimal(str(item.get("price") or "0"))
        if not price.is_finite():
            price = Decimal(0)
    except InvalidOperation:
        price = Decimal(0)
    # 待核实项不计算百分比，同组优先展示已确认条件更多的账号。
    return (bool(unverified), -(score if score is not None else len(matched)), price)
