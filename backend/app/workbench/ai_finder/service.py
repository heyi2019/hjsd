"""按找号条件检索、排序和读取选号站账号详情。"""
from __future__ import annotations

from collections import deque
import re
import time
import urllib.parse

from sqlalchemy.orm import Session

from app.workbench.ai_finder import client, detail_review, glossary, image_proxy, matching, native_filters, requirements, semantic_review
from app.workbench.ai_finder.schemas import (
    FinderDetailOut, FinderFilters, FinderItem, FinderVerificationIn, FinderVerifiedDetailOut, PropertyPair,
)

MAX_PAGES = 8
PAGE_SIZE = 20
SCAN_CAP = MAX_PAGES * PAGE_SIZE


def _resolve_game_id(games: list[dict], name: str | None) -> int | None:
    """按游戏名或别名匹配 game_id；匹配不到返回 None。"""
    if not name or not name.strip():
        return None
    target = name.strip().casefold()
    exact_titles: set[int] = set()
    exact_aliases: set[int] = set()
    partial: set[int] = set()
    for game in games:
        try:
            game_id = int(game["id"])
        except (KeyError, TypeError, ValueError):
            continue
        title = str(game.get("title") or "").strip().casefold()
        raw_aliases = game.get("synonyms") or ""
        aliases = raw_aliases if isinstance(raw_aliases, list) else re.split(r"[,，、]", str(raw_aliases))
        aliases = [str(alias).strip().casefold() for alias in aliases if str(alias).strip()]
        if target == title:
            exact_titles.add(game_id)
        if target in aliases:
            exact_aliases.add(game_id)
        if any(len(candidate) >= 2 and (target in candidate or candidate in target)
               for candidate in [title, *aliases]):
            partial.add(game_id)
    for matches in (exact_titles, exact_aliases, partial):
        if matches:
            return next(iter(matches)) if len(matches) == 1 else None
    return None


def _detail_url(website_url: str, item_id: int, account_id: str) -> str:
    """生成选号站详情深链：真实路由是 `#/game/detail`，账号只在 query 传，path 不带账号段。

    path 若插入账号段（如 `#/game/nnOv/detail`）会被站点当成游戏 id 参数重定向到列表页，
    导致跳不到目标账号。query 用 goods_id + account_id 与站点原生点击一致。
    """
    origin = (website_url or "https://yxjyzh.com/").split("#")[0].rstrip("/")
    query = urllib.parse.urlencode({"goods_id": item_id, "account_id": account_id})
    return f"{origin}/#/game/detail?{query}"


def search(db: Session, requirement: str, website_url: str, limit: int, confirmed_filters: FinderFilters | None = None) -> tuple[FinderFilters, list[FinderItem], int, int, bool, str | None]:
    """返回 (filters, items, scanned, matched, ai_parsed, notice)。matched 为截断前命中总数。"""
    # 词库在搜索开始时读一次：解析阶段用全量词表（游戏尚未确定），
    # 解析出 filters.game 后收敛到「当前游戏 + 通用」供匹配阶段使用。
    started = time.monotonic()
    all_entries = glossary.search_entries(db)
    parsed = requirements.parse_with_ai(db, requirement, all_entries) if confirmed_filters is None else None
    ai_parsed = parsed is not None
    filters = confirmed_filters if confirmed_filters is not None else (parsed or requirements.parse_fallback(requirement))
    notice = None if ai_parsed or confirmed_filters is not None else "AI 未配置或解析失败，已改用关键词匹配"

    account_id = client.account_id_from_url(website_url) or "nnOv"
    games_payload = client.call_api(client.GAME_DIRECTORY, {"account_id": account_id})
    games = list((games_payload.get("data") or {}).get("list") or [])
    game_id = _resolve_game_id(games, filters.game)
    if not (filters.game or "").strip():
        url = urllib.parse.urlsplit(website_url or "")
        query = url.fragment.partition("?")[2] or url.query
        configured = urllib.parse.parse_qs(query).get("id", [])
        if len(configured) == 1 and configured[0].isascii() and configured[0].isdigit():
            game = next((item for item in games if str(item.get("id")) == configured[0]), None)
            if game and game.get("title"):
                game_id = int(configured[0])
                filters = filters.model_copy(update={"game": game["title"]})
    if filters.game and filters.game.strip() and game_id is None:
        message = f"无法确认游戏“{filters.game}”，名称可能不存在或对应多个游戏，请修改后重试"
        return filters, [], 0, 0, ai_parsed, f"{notice}；{message}" if notice else message
    canonical_game = next((str(game.get("title") or "") for game in games
                           if str(game.get("id")) == str(game_id)), "") if game_id is not None else ""
    if confirmed_filters is None and parsed is None:
        requirements.preserve_intent(filters, requirement, all_entries)
    match_filters = filters.model_copy(update={"game": canonical_game or filters.game})
    entries = glossary.scope_entries(all_entries, match_filters.game)
    if confirmed_filters is None and requirements.joint_requirements(match_filters, requirement):
        words = [w if w.startswith(("必须:", "皮肤偏好")) or matching.number_filter(w)
                 or w in matching.COLLECTION_TERMS else "必须:" + w for w in filters.keywords]
        filters = filters.model_copy(update={"keywords": words})
        match_filters = match_filters.model_copy(update={"keywords": words})

    context = {"account_id": account_id}
    if game_id is not None:
        context["game_id"] = str(game_id)
    preferences = requirements.explicit_preferences(match_filters, requirement, entries)
    required = match_filters.model_copy(update={"keywords": [k for k in match_filters.keywords if k not in preferences]})
    queries, degraded = native_filters.prepare(context, match_filters, entries, frozenset(preferences))
    pages = deque((query, 1) for query in queries)
    candidates: dict[int, tuple[dict, frozenset[str]]] = {}
    scanned = 0
    for _ in range(MAX_PAGES):
        if not pages or scanned >= SCAN_CAP:
            break
        query, page = pages.popleft()
        params = {**context, **query.params, "page": page, "size": PAGE_SIZE}
        try:
            payload = client.call_api("/api/account/goods/lists", params)
            if payload.get("success") is False or payload.get("status") not in (None, 0, "0"):
                if game_id is None and str(payload.get("status")) == "131100120":
                    return filters, [], 0, 0, ai_parsed, "请在找号要求中填写游戏名称，或在修改条件中选择游戏。"
                raise client.FinderUpstreamError("选号站未能返回商品列表，请稍后重试")
        except client.FinderUpstreamError:
            if not query.params or scanned:
                raise
            # 新条件被上游拒绝时仅重试一次普通游戏查询，不能沿用未生效的属性。
            pages.clear()
            pages.append((native_filters.Query({}), 1))
            degraded = True
            continue
        data = payload.get("data") or {}
        batch = list(data.get("list") or [])[:SCAN_CAP - scanned]
        scanned += len(batch)
        for item in batch:
            item_id = int(item["id"])
            previous = candidates.get(item_id)
            evidence = query.keywords if previous is None else previous[1] | query.keywords
            candidates[item_id] = item, evidence
        last_page = (data.get("pagination") or {}).get("pages")
        if batch and (not isinstance(last_page, int) or page < last_page):
            pages.append((query, page + 1))

    if degraded:
        notice = "；".join(filter(None, [notice, "选号站部分筛选不可用，已改用本地核对，可能遗漏商品"]))
    elif not scanned and queries and all(query.keywords for query in queries):
        notice = "；".join(filter(None, [notice, "选号站按本次筛选条件未返回商品，可修改条件后重试"]))
    raw_items = [(item, evidence) for item, evidence in candidates.values()
                 if matching.matches(item, required, entries, native=evidence)]
    raw_items.sort(key=lambda pair: matching.rank_key(
        pair[0], match_filters, game_id is not None, entries, native=pair[1]))
    items = []
    auto_review = canonical_game == "王者荣耀" and bool(raw_items)
    reserve = min(limit, detail_review.REVIEW_LIMIT) if auto_review else 0
    for item, evidence in raw_items[:limit + reserve]:
        score, matched_conditions, missed_conditions, unverified_conditions = matching.requirement_match(
            item, match_filters, game_id is not None, entries, native=evidence)
        items.append(FinderItem(
            preferences=preferences,
            id=int(item.get("id")),
            title=str(item.get("title") or ""),
            price=str(item.get("price") or ""),
            sub_title=str(item.get("sub_title") or ""),
            skin_count=matching.skin_count(f"{item.get('title') or ''} {item.get('sub_title') or ''}".lower()),
            image=image_proxy.signed_url((item.get("images") or [None])[0] if item.get("images") else None),
            source_url=_detail_url(website_url, int(item.get("id")), account_id),
            match_score=score,
            matched_conditions=matched_conditions,
            missed_conditions=missed_conditions,
            unverified_conditions=unverified_conditions,
        ))
    removed = 0
    if auto_review:
        catalog = semantic_review.catalog(entries, requirement, match_filters) if ai_parsed else []
        references = tuple(dict.fromkeys(row["canonical"] for row in catalog))

        def inspect(item: FinderItem) -> detail_review.Inspection:
            detail, groups = _read_detail(item.id, website_url)
            return detail_review.verify(detail, groups, item, entries, references)

        items, removed, report, details = detail_review.review_top(
            items, limit, required.keywords, inspect, entries,
        )
        notice = "；".join(filter(None, [notice, report]))
        if ai_parsed and details and db is not None:
            items, semantic_notice = semantic_review.review(
                db, requirement, items, details, catalog, started=started,
            )
            notice += "；" + semantic_notice
        if any(word.removeprefix("必须:").startswith("总场次")
               for item in items for word in item.unverified_conditions):
            notice += "；部分商品缺少一致的总场次数据，场次待核实"
    # 复核后无可推荐商品时，不能把未读取详情的剩余列表计作命中。
    matched = 0 if auto_review and not items else len(raw_items) - removed
    return filters, items, scanned, matched, ai_parsed, notice


def get_detail(item_id: int, website_url: str) -> FinderDetailOut:
    return _read_detail(item_id, website_url)[0]


def get_verified_detail(item_id: int, website_url: str, conditions: FinderVerificationIn | FinderItem,
                        entries: list[dict]) -> FinderVerifiedDetailOut:
    detail, groups = _read_detail(item_id, website_url)
    return detail_review.verify(detail, groups, conditions, glossary.scope_entries(entries, detail.game)).detail


def _read_detail(item_id: int, website_url: str) -> tuple[FinderDetailOut, list[dict]]:
    """只在服务内读取原始图鉴，不把整个皮肤清单传到客户端。"""
    account_id = client.account_id_from_url(website_url) or "nnOv"
    payload = client.call_api("/api/account/goods/detail", {"id": item_id, "account_id": account_id})
    data = payload.get("data") or {}
    if (payload.get("success") is False or payload.get("status") not in (None, 0, "0")
            or not isinstance(data, dict) or str(data.get("id")) != str(item_id)):
        raise client.FinderUpstreamError("选号站未返回该账号详情，可能已下架")

    detail = data.get("propertyDetail")
    detail = detail if isinstance(detail, dict) else {}
    info = detail.get("propertiesInfo")
    groups = info.get("fps") if isinstance(info, dict) else []
    groups = [g for g in groups if isinstance(g, dict)] if isinstance(groups, list) else []

    def pairs(key: str) -> list[PropertyPair]:
        raw = detail.get(key) or []
        result: list[PropertyPair] = []
        for pair in raw if isinstance(raw, list) else []:
            if isinstance(pair, dict) and pair.get("name"):
                result.append(PropertyPair(name=str(pair["name"]), value=str(pair["value"] if pair.get("value") is not None else "-")))
        return result

    screenshots: list[str] = []
    for group in [*groups, detail]:
        container = group.get("gameImage")
        images = container.get("screenshots") if isinstance(container, dict) else None
        for image in images if isinstance(images, list) else []:
            value = image.get("url") if isinstance(image, dict) else image
            if isinstance(value, str) and value and value not in screenshots:
                screenshots.append(value)

    screenshots = [signed for url in screenshots if (signed := image_proxy.signed_url(url))]
    properties = pairs("basePropertyPairs")
    description = str(data.get("sub_title") or "")
    return FinderDetailOut(
        collections=matching.collection_evidence(groups, properties, description),
        id=int(data["id"]),
        game=str(data.get("game_title") or ""),
        area=str(data.get("area") or ""),
        server=str(data.get("server") or ""),
        price=str(data.get("price") or ""),
        status=str(data.get("status_desc") or ""),
        # 选号站详情接口无 game_nickname 字段；账号名与站点详情页/列表卡片一致，取 area + server。
        title=" ".join(part for part in (str(data.get("area") or ""), str(data.get("server") or "")) if part),
        description=description,
        cover=image_proxy.signed_url(data.get("first_image") or data.get("image")),
        screenshots=screenshots[:9],
        properties=properties,
        safety=pairs("safePropertyPairs"),
        listed_at=data.get("upper_at"),
        source_url=_detail_url(website_url, int(data["id"]), account_id),
    ), groups
