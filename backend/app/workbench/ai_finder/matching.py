"""AI 找号商品条件核验与排序。"""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation

from app.workbench.ai_finder import glossary
from app.workbench.ai_finder.schemas import FinderFilters


def keyword_forms(keyword: str, entries: list[dict] | None = None) -> list[str]:
    """把"皮肤多/段位高/皮肤丰富"还原为可字面匹配的核心词，并按简称库双向扩展。"""
    value = keyword.strip().lower()
    if not value:
        return []
    forms = [value]
    for prefix in ("拥有", "带有", "有", "带"):
        if value.startswith(prefix) and len(value) > len(prefix):
            forms.append(value[len(prefix):])
            break
    for suffix in ("多", "高", "丰富", "好", "高段位", "以上"):
        if value.endswith(suffix) and len(value) > len(suffix):
            forms.append(value[:-len(suffix)])
    # 简称库：瑶瑶→瑶、天鹅→天鹅之梦；反向也扩展，确保标准词输入能命中简称描述。
    for form in list(forms):
        forms.extend(glossary.expand_term(form, entries or []))
    return list(dict.fromkeys(forms))


def skin_count(haystack: str) -> int | None:
    counts = {int(match.group(1)) for pattern in (
        r"皮肤(?:数量|总数|数)\s*[:：]?\s*(\d+)", r"(?<![\d.])(\d+)\s*(?:个)?皮肤(?!数|碎片)",
    ) for match in re.finditer(pattern, haystack)
        if not re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没)\s*$", haystack[max(0, match.start() - 6):match.start()])}
    return next(iter(counts)) if len(counts) == 1 else None


def _skin_minimum(keyword: str) -> int | None:
    count_requirement = (re.fullmatch(r"皮肤(?:数量|总数|数)?\s*(?:至少|不少于|不低于|≥)\s*(\d+)\s*个?", keyword.strip())
                         or re.fullmatch(r"(?:至少|不少于|不低于|≥)\s*(\d+)\s*个?皮肤", keyword.strip())
                         or re.fullmatch(r"(\d+)\s*个?皮肤(?:以上|及以上)", keyword.strip()))
    return int(count_requirement.group(1)) if count_requirement else None


def _face_status(haystack: str) -> bool | None:
    subject = r"二次(?!实名|记录|人脸记录)(?:人脸(?:验证)?)?(?!记录)"
    negative_pattern = rf"(?:无需|不需要|无须|没有|无){subject}"
    negative = bool(re.search(negative_pattern, haystack))
    positive = bool(re.search(rf"(?:需要|有|要){subject}", re.sub(negative_pattern, '', haystack)))
    return None if positive == negative else positive


def _keyword_present(haystack: str, keyword: str, entries: list[dict] | None = None) -> bool | None:
    """判断可核实条件；模糊要求或缺少数量时返回 None。"""
    keyword = keyword.removeprefix('必须:')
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
    minimum = int(preference.group(1)) if preference else _skin_minimum(keyword)
    if minimum is not None:
        count = skin_count(haystack)
        return count >= minimum if count is not None else None
    for form in keyword_forms(keyword, entries):
        for match in re.finditer(re.escape(form), haystack):
            prefix = haystack[max(0, match.start() - 6):match.start()]
            if not re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没)\s*$", prefix):
                return True
    return False


def _explicitly_absent(haystack: str, keyword: str, entries: list[dict] | None = None) -> bool:
    """仅在商品明确否认该条件时，认为排除条件已核实。"""
    if keyword.strip() == '二次人脸':
        return _face_status(haystack) is False
    for form in keyword_forms(keyword, entries):
        for match in re.finditer(re.escape(form), haystack):
            prefix = haystack[max(0, match.start() - 6):match.start()]
            if re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没)\s*$", prefix):
                return True
    return False


def matches(item: dict, filters: FinderFilters, entries: list[dict] | None = None) -> bool:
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
        hits = [_keyword_present(haystack, keyword, entries) for keyword in filters.keywords]
        if any((keyword.startswith('必须:') or _skin_minimum(keyword) is not None) and hit is False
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


def requirement_match(item: dict, filters: FinderFilters, game_resolved: bool, entries: list[dict] | None = None) -> tuple[int | None, list[str], list[str], list[str]]:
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
        hit = _keyword_present(haystack, keyword, entries)
        (unverified if hit is None else matched if hit else missed).append(keyword)
    for keyword in filters.exclude_keywords:
        hit = _keyword_present(haystack, keyword, entries)
        if hit is True:
            missed.append(f"排除:{keyword}")
        elif hit is False and _explicitly_absent(haystack, keyword, entries):
            matched.append(f"排除:{keyword}")
        else:
            unverified.append(f"排除:{keyword}")

    total = len(matched) + len(missed)
    score = None if unverified else round(len(matched) * 100 / total) if total else 100
    return score, matched, missed, unverified


def rank_key(item: dict, filters: FinderFilters, game_resolved: bool, entries: list[dict] | None = None) -> tuple:
    """要求命中度越高越靠前；其次按价格从低到高。"""
    score, _, _, unverified = requirement_match(item, filters, game_resolved, entries)
    try:
        price = Decimal(str(item.get("price") or "0"))
        if not price.is_finite():
            price = Decimal(0)
    except InvalidOperation:
        price = Decimal(0)
    return (bool(unverified), -(score or 0), price)
