"""王者荣耀详情复核。只使用本次查询返回的结构化属性和图鉴，不请求模型。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, wait
from decimal import Decimal, InvalidOperation
import re
from time import monotonic
from typing import Callable, Iterator, NamedTuple

from pydantic import ValidationError

from app.workbench.ai_finder import client, glossary, matching
from app.workbench.ai_finder.schemas import (
    FinderDetailOut, FinderItem, FinderPriceBasis, FinderVerificationIn, FinderVerifiedDetailOut,
)

REVIEW_LIMIT = 3
REVIEW_SECONDS = 6
_POOL = ThreadPoolExecutor(max_workers=REVIEW_LIMIT, thread_name_prefix="finder-detail")


def _number(value) -> int | None:
    return int(value) if re.fullmatch(r"[0-9]{1,8}", str(value)) else None


def _price(value: str) -> Decimal | None:
    try:
        price = Decimal(value)
    except InvalidOperation:
        return None
    return price if price.is_finite() and price >= 0 else None


def _consensus(values: set[bool]) -> bool | None:
    return next(iter(values)) if len(values) == 1 else None


def _counts(detail: FinderDetailOut) -> set[int]:
    reported = {n for p in detail.properties if p.name in ("皮肤数", "皮肤总数", "皮肤数量")
                and (n := _number(p.value)) is not None}
    album = {g.owned for g in detail.collections if g.name == "皮肤"}
    summary = matching.skin_count(detail.description)
    # 图鉴可能只展示部分皮肤。仅在摘要和基础属性明确一致、图鉴记录更少时采用商品总数。
    # 该规则不确认全收集，也不能根据部分图鉴断言某一皮肤未拥有。
    if summary is not None and reported == {summary} and all(n <= summary for n in album):
        return reported
    return reported | album | ({summary} if summary is not None else set())


def _numeric_values(detail: FinderDetailOut, title: str) -> set[int]:
    values = {n for p in detail.properties if p.name.strip() == title
              and (n := _number(p.value.strip())) is not None}
    if title in ("农场等级", "总场次"):
        # 不把排位场次、战力、积分或招募要求当作商品属性。
        pattern = rf"(?<![\u3400-\u9fff]){title}\s*[:：]?\s*([0-9]{{1,8}})(?![\d.])"
        values.update(int(n) for n in re.findall(pattern, detail.description))
    return values


def _numeric_evidence(detail: FinderDetailOut, rule: matching.NumberFilter, counts: set[int]) -> bool | None:
    values = counts if rule.title == "皮肤数" else _numeric_values(detail, rule.title)
    return _consensus({rule.accepts(n) for n in values})


def _level_evidence(detail: FinderDetailOut, word: str, entries: list[dict]) -> set[bool]:
    """只核验当前段位和贵族档位，不从最高段位、皮肤名称等文本推断。"""
    forms = set(glossary.expand_term(word, entries))
    vip = re.fullmatch(r"(?:贵族(?:等级)?|[vV])(\d{1,2})级?", word)
    if vip:
        forms.add(f"v{int(vip[1])}")
    ranks = {"传奇王者", "荣耀王者", "至圣王者", "绝世王者", "无双王者", "非凡王者",
             "星耀", "钻石", "铂金", "黄金", "白银", "青铜"}
    if vip or forms & {"荣耀贵族", "无双贵族"}:
        field = "贵族等级"
    elif word == "段位王者":
        field, forms = "段位", {"王者"}
    elif forms & ranks:
        field = "段位"
    else:
        return set()
    return {p.value.strip().casefold() in forms for p in detail.properties
            if p.name == field and p.value.strip() not in ("", "-", "未知")}


def _badge_owned(groups: list[dict], hero: str, kind: str) -> bool | None:
    albums = [g for g in groups if g.get("title") == "国标"]
    if len(albums) != 1:
        return None
    album = albums[0]
    types = [s for s in client.dict_rows(album.get("sps")) if s.get("title") == "国标类型"]
    if len(types) != 1 or types[0].get("id") is None:
        return None
    categories = {}
    for choice in client.dict_rows(types[0].get("pvs")):
        key = str(choice.get("id"))
        if choice.get("id") is None or key in categories or choice.get("title") not in ("大国标", "小国标"):
            return None
        categories[key] = choice["title"]
    rows = client.dict_rows(album.get("ups"))
    hits = [row for row in rows if row.get("title") == hero]
    if len(hits) != 1:
        return None
    links = [categories.get(str(r.get("pvId"))) for r in client.dict_rows(hits[0].get("relations"))
             if str(r.get("spId")) == str(types[0]["id"])]
    if len(links) != 1 or not links[0]:
        return None
    if links[0] == kind:
        return True
    if (album.get("countType") == "ALL" and len(rows) == _number(album.get("hasNum"))
            and len(rows) <= (_number(album.get("total")) or 0)):
        return False
    return None


def _skin_names(entries: list[dict]) -> dict[str, set[tuple[str, str]]]:
    index = {}
    for entry in entries:
        hero = entry.get("hero")
        name = entry.get("name") or entry.get("canonical")
        if entry.get("type") != "skin" or not hero or not name:
            continue
        for label in (entry.get("alias"), entry.get("canonical"), hero + name, hero + "-" + name):
            if label:
                index.setdefault(label, set()).add((hero, name))
    return index


def _star_owned(group: dict, name: str) -> bool | None:
    """星元图鉴有时只有品质关系，例如“款式-英雄”，不能只按款式匹配。"""
    types = {(str(s["id"]), str(v["id"])) for s in client.dict_rows(group.get("sps"))
             if s.get("title") == "品质" and s.get("id") is not None
             for v in client.dict_rows(s.get("pvs")) if v.get("title") in ("星元皮", "星元皮肤")
             and v.get("id") is not None}
    target = matching.star_key(name)
    for item in client.dict_rows(group.get("ups")):
        if not any((str(r.get("spId")), str(r.get("pvId"))) in types
                   for r in client.dict_rows(item.get("relations"))):
            continue
        title = str(item.get("title") or "")
        for label in (title, "".join(reversed(title.rsplit("-", 1)))):
            if matching.star_key(label) == target:
                return True
    return None


def _skin_owned(group: dict, owners: list[dict], hero: str, skin: str) -> bool | None:
    """同名皮肤按当前图鉴内的关系 ID 归属，缺少归属或清单不完整时不推断缺失。"""
    links = {(str(owner["id"]), str(pair["id"])) for owner in owners if owner.get("id") is not None
             for pair in client.dict_rows(owner.get("pvs")) if pair.get("title") == hero and pair.get("id") is not None}
    inventory = client.dict_rows(group.get("ups"))
    ambiguous = False
    for item in inventory:
        title = str(item.get("title") or "")
        if title in {hero + skin, hero + "-" + skin}:
            return True
        if title != skin:
            continue
        relations = {(str(r.get("spId")), str(r.get("pvId"))) for r in client.dict_rows(item.get("relations"))}
        if links & relations:
            return True
        if not links or not any(a == b for a, _ in links for b, _ in relations):
            ambiguous = True
    if (not ambiguous and len(links) == 1 and len(inventory) == _number(group.get("hasNum"))
            and len(inventory) <= (_number(group.get("total")) or 0) and group.get("countType") == "ALL"
            and all(item.get("title") for item in inventory)):
        return False
    return None


def _hero_owned(detail: FinderDetailOut, groups: list[dict], name: str) -> bool | None:
    rows = [g for g in groups if g.get("title") == "英雄" and g.get("countType") == "ALL"]
    if len(rows) != 1:
        return None
    group = rows[0]
    heroes = client.dict_rows(group.get("ups"))
    names = {row["title"] for row in heroes if isinstance(row.get("title"), str) and row["title"].strip()}
    if name in names:
        return True
    # 选号站有时只展示稀有英雄。图鉴与商品总数不一致时不能从缺项推断没有。
    if (isinstance(group.get("ups"), list) and len(group["ups"]) == len(names)
            and any(c.name == "英雄" and c.complete is not None and c.owned == len(names)
                    for c in detail.collections)):
        return False
    return None


class Inspection(NamedTuple):
    detail: FinderVerifiedDetailOut
    atlas: dict[str, bool | None]


def verify(detail: FinderDetailOut, groups: list[dict], conditions: FinderVerificationIn | FinderItem,
           entries: list[dict], references: tuple[str, ...] = ()) -> Inspection:
    evidence = {term: group.complete for group in detail.collections for term in group.terms}
    if detail.game != "王者荣耀":
        result = FinderVerifiedDetailOut(**detail.model_dump(), verification=matching.verify_conditions(conditions, evidence))
        return Inspection(result, {})

    skins = [g for g in groups if g.get("title") == "皮肤" and g.get("countType") == "ALL"]
    group = skins[0] if len(skins) == 1 else {}
    owners = [s for s in client.dict_rows(group.get("sps")) if s.get("title") == "英雄"]
    by_hero = [p for s in owners for p in client.dict_rows(s.get("pvs"))]
    counts = _counts(detail)
    skin_names = _skin_names(entries)
    stars = matching.star_aliases(entries)
    hero_names = {label: e["canonical"] for e in entries if e.get("type") == "hero" and e.get("canonical")
                  for label in (e.get("alias"), e["canonical"]) if label}
    assets = set(matching.COLLECTION_TERMS)
    identity = {p.value for p in detail.safety if p.name == "实名"}
    price = _price(detail.price)
    labels = conditions.matched_conditions + conditions.missed_conditions + conditions.unverified_conditions
    # 补查原话提到、首轮可能漏掉的资料。只为语义审核提供证据，不增加买家筛选条件。
    for label in dict.fromkeys([*labels, *references]):
        word = label.removeprefix("排除:").removeprefix("必须:").strip()
        if word in matching.COLLECTION_TERMS:
            evidence.setdefault(word, None)
            continue
        hero = re.fullmatch(r"(.+?)(?:满皮|全皮肤?)", word)
        rule = matching.number_filter(word)
        badge = re.fullmatch(r"([大小]国标)(.+)", word)
        series = re.fullmatch(r"(.+?)(?:全套|整套)", word)
        star = matching.resolve_star(word, stars)
        preferred = re.fullmatch(r"皮肤偏好\s*(\d+)\s*个?", word)
        if star:
            assets.add(word)
            evidence[word] = _star_owned(group, star)
        elif series or hero:
            assets.add(word)
            if series:
                rows = [p for s in client.dict_rows(group.get("sps")) if s.get("title") == "系列"
                        for p in client.dict_rows(s.get("pvs")) if p.get("title") == series[1]]
            else:
                rows = [p for p in by_hero if p.get("title") == hero[1]]
            evidence[word] = None
            if len(rows) == 1:
                owned, total = _number(rows[0].get("hasNum")), _number(rows[0].get("total"))
                if owned is not None and total and owned <= total:
                    evidence[word] = owned == total
        elif preferred:
            evidence[word] = _consensus({n >= int(preferred[1]) for n in counts})
        elif rule:
            evidence[word] = _numeric_evidence(detail, rule, counts)
        elif badge:
            assets.add(word)
            evidence[word] = _badge_owned(groups, hero_names.get(badge[2], badge[2]), badge[1])
        elif word in ("实名可改", "实名可修改", "可二次实名", "实名不可改", "实名不可修改", "不可二次实名"):
            evidence[word] = _consensus({("不可" in value) == ("不可" in word) for value in identity
                                         if value in ("可二次实名", "不可二次实名", "可修改", "不可修改")})
        elif word.startswith("游戏:"):
            evidence[word] = word[3:] == detail.game
        elif word.startswith("平台:"):
            evidence[word] = word[3:].casefold() in detail.area.casefold() if detail.area else None
        elif word.startswith("区服:") and detail.server and detail.server != "默认服":
            evidence[word] = word[3:].casefold() == detail.server.casefold()
        elif word.startswith(("价格≥", "价格≤")):
            bound = _price(word[3:])
            if bound is not None:
                evidence[word] = None if price is None else (price >= bound if word[2] == "≥" else price <= bound)
        elif word in hero_names:
            assets.add(word)
            evidence[word] = _hero_owned(detail, groups, hero_names[word])
        elif word in skin_names:
            assets.add(word)
            known = skin_names[word]
            evidence[word] = _skin_owned(group, owners, *next(iter(known))) if len(known) == 1 else None
            if evidence[word] is False and (len(counts) > 1 or any(
                    c.name == "皮肤" and c.complete is None for c in detail.collections)):
                evidence[word] = None
        elif levels := _level_evidence(detail, word, entries):
            evidence[word] = _consensus(levels)
    verified = matching.verify_conditions(conditions, evidence)
    # 组内只比较客户点名的资产。列表文字、缺失实名或不确定的条件不能单独作为比价依据。
    terms = {label.removeprefix("必须:").strip() for label in verified.matched_conditions
             if not label.startswith("排除:")}
    basis = None
    if (terms & assets and all(evidence.get(term) is True for term in terms)
            and not verified.unverified_conditions and not verified.missed_conditions
            and detail.status in {"已上架", "在售", "出售中"} and price is not None and price > 0
            and re.fullmatch(r"\d+(?:\.\d{1,2})?", detail.price)
            and detail.area.strip() not in {"", "-", "未知"} and detail.server.strip() not in {"", "-", "未知"}
            and len(identity) == 1 and identity <= {"可二次实名", "不可二次实名", "可修改", "不可修改"}):
        basis = FinderPriceBasis(area=detail.area.strip(), server=detail.server.strip(), identity=next(iter(identity)))
    detail_out = FinderVerifiedDetailOut(**detail.model_dump(), verification=verified, price_basis=basis)
    targets = {label.removeprefix("排除:").removeprefix("必须:").strip() for label in labels}
    targets.update(references)
    return Inspection(detail_out, {k: evidence[k] for k in sorted(targets & assets) if k in evidence})


def _reject(detail: FinderVerifiedDetailOut, keywords: list[str]) -> bool:
    if detail.status in {"已售", "已售出", "已出售", "已下架", "下架", "已删除"}:
        return True
    if detail.game and detail.game != "王者荣耀":
        return True
    for label in detail.verification.missed_conditions:
        if (label.startswith(("必须:", "排除:", "平台:", "区服:", "价格≥", "价格≤"))
                or label in matching.COLLECTION_TERMS or (label in keywords and matching.number_filter(label))):
            return True
    # 复核后仍按列表的任选规则，全部实质要求均被证伪时不保留。
    terms = [word for word in keywords if not word.startswith("皮肤偏好")]
    return bool(terms) and all(word in detail.verification.missed_conditions for word in terms)


def _read_batch(
    items: list[FinderItem], load: Callable[[FinderItem], Inspection], deadline: float,
) -> Iterator[tuple[FinderItem, Inspection | None]]:
    """每批仅把商品数据交给工作线程，所有批次共用一次详情复核时限。"""
    jobs = [(item, _POOL.submit(load, item)) for item in items]
    done, pending = wait([future for _, future in jobs], timeout=max(0, deadline - monotonic()))
    for future in pending:
        future.cancel()
    for item, future in jobs:
        try:
            if future not in done:
                raise TimeoutError
            inspection = future.result()
            if not inspection.detail.game:
                raise client.FinderUpstreamError("详情缺少游戏名称")
        except (client.FinderUpstreamError, TimeoutError, ValidationError):
            inspection = None
        yield item, inspection


def review_top(
    items: list[FinderItem], limit: int, keywords: list[str], load: Callable[[FinderItem], Inspection],
    entries: list[dict],
) -> tuple[list[FinderItem], int, str, dict[int, Inspection]]:
    """总场次硬条件被详情证伪后，只用读到详情的候选补位，最多补查三件。"""
    deadline = monotonic() + REVIEW_SECONDS
    target = min(limit, REVIEW_LIMIT)
    cap = min(len(items), target + REVIEW_LIMIT)
    attempted = 0
    reviewed, failed = [], []
    conflicting_counts = set()
    accepted = {}
    while attempted < cap and len(reviewed) < target:
        batch = items[attempted:min(cap, attempted + target - len(reviewed))]
        attempted += len(batch)
        for item, inspection in _read_batch(batch, load, deadline):
            if inspection is None:
                labels = item.matched_conditions + item.unverified_conditions
                failed.append(item.model_copy(update=dict(match_score=None, matched_conditions=[],
                                                          unverified_conditions=labels)))
                continue
            detail = inspection.detail
            if _reject(detail, keywords):
                if any(label in keywords and (rule := matching.number_filter(label)) and rule.title == "总场次"
                       for label in detail.verification.missed_conditions):
                    conflicting_counts.update(_numeric_values(detail, "总场次"))
                continue
            accepted[item.id] = inspection
            changes = detail.verification.model_dump()
            changes["price_basis"] = detail.price_basis
            if _price(detail.price) is not None:
                changes["price"] = detail.price
            counts = _counts(detail)
            if counts:
                changes["skin_count"] = next(iter(counts)) if len(counts) == 1 else None
            reviewed.append(item.model_copy(update=changes))
        if not conflicting_counts or monotonic() >= deadline:
            break
    reviewed.sort(key=lambda item: (item.match_score is None, -(item.match_score or 0),
                                    -len(item.matched_conditions), _price(item.price) or Decimal(0)))
    dropped = attempted - len(reviewed) - len(failed)
    parts = [f"详情复核 {attempted} 个，剔除 {dropped} 个"]
    if conflicting_counts:
        numbers = "、".join(map(str, sorted(conflicting_counts)[:REVIEW_LIMIT]))
        parts.append(f"商品详情标注的总场次（{numbers} 场）与要求不符")
        if not reviewed:
            parts.append("本次复核未找到可推荐的候选")
    if reviewed:
        parts.append(f"前 {len(reviewed)} 个已读取详情")
    if failed:
        action = "未列入推荐" if conflicting_counts else "待核实"
        parts.append(f"{len(failed)} 个详情暂不可用，{action}")
    if conflicting_counts:
        if attempted < len(items):
            parts.append("未复核的候选暂不推荐")
        return reviewed, dropped, "，".join(parts), accepted
    remaining = items[attempted:attempted + limit - len(reviewed) - len(failed)]
    if remaining:
        parts.append("其余候选按列表筛选")
        # 标题中的英雄可能只是皮肤归属。未读取图鉴时，不能把它当作已拥有英雄的证据。
        pending = {label: None for e in entries if e.get("type") in {"hero", "skin"}
                   for label in (e.get("alias"), e.get("canonical")) if label}
        remaining = [item.model_copy(update=matching.verify_conditions(item, pending).model_dump())
                     for item in remaining]
    return reviewed + failed + remaining, dropped, "，".join(parts), accepted
