"""王者荣耀详情复核。只使用本次查询返回的结构化属性和图鉴，不请求模型。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor, wait
from decimal import Decimal, InvalidOperation
import re
from typing import Callable

from pydantic import ValidationError

from app.workbench.ai_finder import client, matching
from app.workbench.ai_finder.schemas import (
    FinderDetailOut, FinderItem, FinderMatch, FinderVerificationIn, FinderVerifiedDetailOut,
)

REVIEW_LIMIT = 3
REVIEW_SECONDS = 6
_POOL = ThreadPoolExecutor(max_workers=REVIEW_LIMIT, thread_name_prefix="finder-detail")


def _rows(value) -> list[dict]:
    return [row for row in value if isinstance(row, dict)] if isinstance(value, list) else []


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
    values = [p.value for p in detail.properties if p.name in ("皮肤数", "皮肤总数", "皮肤数量")]
    values.extend(g.owned for g in detail.collections if g.name == "皮肤")
    values.append(matching.skin_count(detail.description))
    return {n for value in values if (n := _number(value)) is not None}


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


def _skin_owned(group: dict, owners: list[dict], hero: str, skin: str) -> bool | None:
    """同名皮肤按当前图鉴内的关系 ID 归属，缺少归属或清单不完整时不推断缺失。"""
    links = {(str(owner["id"]), str(pair["id"])) for owner in owners if owner.get("id") is not None
             for pair in _rows(owner.get("pvs")) if pair.get("title") == hero and pair.get("id") is not None}
    inventory = _rows(group.get("ups"))
    ambiguous = False
    for item in inventory:
        title = str(item.get("title") or "")
        if title in {hero + skin, hero + "-" + skin}:
            return True
        if title != skin:
            continue
        relations = {(str(r.get("spId")), str(r.get("pvId"))) for r in _rows(item.get("relations"))}
        if links & relations:
            return True
        if not links or not any(a == b for a, _ in links for b, _ in relations):
            ambiguous = True
    if (not ambiguous and len(links) == 1 and len(inventory) == _number(group.get("hasNum"))
            and len(inventory) <= (_number(group.get("total")) or 0) and group.get("countType") == "ALL"
            and all(item.get("title") for item in inventory)):
        return False
    return None


def verify(detail: FinderDetailOut, groups: list[dict], conditions: FinderVerificationIn | FinderItem,
           entries: list[dict]) -> FinderMatch:
    evidence = {term: group.complete for group in detail.collections for term in group.terms}
    if detail.game != "王者荣耀":
        return matching.verify_conditions(conditions, evidence)

    skins = [g for g in groups if g.get("title") == "皮肤" and g.get("countType") == "ALL"]
    group = skins[0] if len(skins) == 1 else {}
    owners = [s for s in _rows(group.get("sps")) if s.get("title") == "英雄"]
    by_hero = [p for s in owners for p in _rows(s.get("pvs"))]
    counts = _counts(detail)
    skin_names = _skin_names(entries)
    identity = {p.value for p in detail.safety if p.name == "实名"}
    price = _price(detail.price)
    labels = conditions.matched_conditions + conditions.missed_conditions + conditions.unverified_conditions
    for label in labels:
        word = label.removeprefix("排除:").removeprefix("必须:").strip()
        if word in matching.COLLECTION_TERMS:
            evidence.setdefault(word, None)
            continue
        hero = re.fullmatch(r"(.+?)(?:满皮|全皮肤?)", word)
        lower = matching.skin_minimum(word)
        bounds = matching.skin_range(word)
        if hero:
            rows = [p for p in by_hero if p.get("title") == hero[1]]
            evidence[word] = None
            if len(rows) == 1:
                owned, total = _number(rows[0].get("hasNum")), _number(rows[0].get("total"))
                if owned is not None and total and owned <= total:
                    evidence[word] = owned == total
        elif lower is not None:
            evidence[word] = _consensus({n >= lower for n in counts})
        elif bounds:
            evidence[word] = _consensus({bounds[0] <= n <= bounds[1] for n in counts})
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
        elif word in skin_names:
            known = skin_names[word]
            evidence[word] = _skin_owned(group, owners, *next(iter(known))) if len(known) == 1 else None
            if evidence[word] is False and len(counts) > 1:
                evidence[word] = None
    return matching.verify_conditions(conditions, evidence)


def _reject(detail: FinderVerifiedDetailOut, keywords: list[str]) -> bool:
    if detail.status in {"已售", "已售出", "已出售", "已下架", "下架", "已删除"}:
        return True
    if detail.game and detail.game != "王者荣耀":
        return True
    for label in detail.verification.missed_conditions:
        if (label.startswith(("必须:", "排除:", "平台:", "区服:", "价格≥", "价格≤"))
                or label in matching.COLLECTION_TERMS or matching.skin_minimum(label) is not None
                or matching.skin_range(label) is not None):
            return True
    # 复核后仍按列表的任选规则，全部实质要求均被证伪时不保留。
    terms = [word for word in keywords if not word.startswith("皮肤偏好")]
    return bool(terms) and all(word in detail.verification.missed_conditions for word in terms)


def review_top(
    items: list[FinderItem], limit: int, keywords: list[str], load: Callable[[FinderItem], FinderVerifiedDetailOut],
) -> tuple[list[FinderItem], int, str]:
    """并行核对首批候选。仅把商品数据交给工作线程，不跨线程共享数据库会话。"""
    jobs = [(item, _POOL.submit(load, item)) for item in items[:min(limit, REVIEW_LIMIT)]]
    done, pending = wait([future for _, future in jobs], timeout=REVIEW_SECONDS)
    for future in pending:
        future.cancel()
    reviewed, failed = [], []
    for item, future in jobs:
        try:
            if future not in done:
                raise TimeoutError
            detail = future.result()
            if not detail.game:
                raise client.FinderUpstreamError("详情缺少游戏名称")
        except (client.FinderUpstreamError, TimeoutError, ValidationError):
            labels = item.matched_conditions + item.unverified_conditions
            failed.append(item.model_copy(update=dict(match_score=None, matched_conditions=[],
                                                      unverified_conditions=labels)))
            continue
        if _reject(detail, keywords):
            continue
        changes = detail.verification.model_dump()
        if _price(detail.price) is not None:
            changes["price"] = detail.price
        counts = _counts(detail)
        if counts:
            changes["skin_count"] = next(iter(counts)) if len(counts) == 1 else None
        reviewed.append(item.model_copy(update=changes))
    reviewed.sort(key=lambda item: (item.match_score is None, -(item.match_score or 0),
                                    -len(item.matched_conditions), _price(item.price) or Decimal(0)))
    dropped = len(jobs) - len(reviewed) - len(failed)
    parts = [f"详情复核 {len(jobs)} 个，剔除 {dropped} 个"]
    if reviewed:
        parts.append(f"前 {len(reviewed)} 个已读取详情")
    if failed:
        parts.append(f"{len(failed)} 个详情暂不可用，待核实")
    if len(items) > len(jobs) and len(reviewed) + len(failed) < limit:
        parts.append("其余候选按列表筛选")
    return (reviewed + failed + items[len(jobs):])[:limit], dropped, "，".join(parts)
