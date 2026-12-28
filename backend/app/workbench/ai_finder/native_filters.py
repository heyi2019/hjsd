"""将本次已解析的条件转换为选号站当前游戏的区服、价格和属性查询。"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal
import json
import re

from app.workbench.ai_finder import client, matching
from app.workbench.ai_finder.schemas import FinderFilters

SERVERS = "/api/account/game/servers"
PROPERTIES = "/api/game/v2/goods/filter"


@dataclass
class Query:
    params: dict
    # 原站属性筛中的商品可能省略描述，这些条件仍需在本地核实。
    keywords: frozenset[str] = frozenset()


def _directory(path: str, context: dict) -> list[dict]:
    payload = client.call_api(path, context)
    if (payload.get("success") is False or payload.get("status") not in (None, 0, "0")
            or not isinstance(payload.get("data"), list)):
        raise client.FinderUpstreamError("选号站筛选目录不可用")
    return client.dict_rows(payload["data"])


def _key(text: str) -> str:
    return re.sub(r"[\s·•-]", "", text).casefold()


def _named(rows: list[dict], name: str | None) -> dict | None:
    if not name or not name.strip():
        return None
    hits = [row for row in rows if _key(str(row.get("title"))) == _key(name)
            and str(row.get("id", "")).isdigit() and int(row["id"]) > 0]
    return hits[0] if len(hits) == 1 else None


def _names(word: str, entries: list[dict]) -> set[str]:
    names = {_key(word)}
    for entry in entries:
        if (entry.get("game") == "王者荣耀" and entry.get("type") in ("item", "term")
                and entry.get("alias") and _key(entry.get("canonical") or "") == _key(word)):
            # 资料库的标准词和原站选项名可能不同，仍由下游对候选属性 ID 去重判歧。
            names.add(_key(entry["alias"]))
        if _key(str(entry.get("alias", ""))) == _key(word) and entry.get("canonical"):
            names.add(_key(entry["canonical"]))
            if entry.get("type") == "skin" and entry.get("hero"):
                names.add(_key(entry["hero"] + (entry.get("name") or entry["canonical"])))
    if word.endswith(("满皮", "全皮肤")):
        names.add(re.sub(r"(?:满皮|全皮肤)$", "全皮", word))
    return names


def _labels(group: dict, title: str, game: str) -> set[str]:
    heading = str(group.get("title") or "")
    labels = {title, heading + title}
    if heading == "人脸包赔":
        labels = {title + heading, heading + title}
        if title == "支持":
            labels.add(heading)
    if heading == "实名" and title == "可二次实名":
        labels.update(("实名可改", "实名可以改", "实名可修改", "实名可以修改"))
    if heading == "实名" and title == "不可二次实名":
        labels.update(("实名不可改", "实名不可修改"))
    if game == "王者荣耀" and group.get("puid") == "pifu" and title.startswith(heading) and heading:
        labels.add(title[len(heading):])
    if game == "王者荣耀" and heading == "段位" and title == "王者":
        labels.discard("王者")
    return {_key(label) for label in labels if label}


def _attribute(keyword: str, properties: list[dict], game: str, entries: list[dict]) -> dict | None:
    word = keyword.removeprefix("必须:").strip()
    names = _names(word, entries)
    if game == "王者荣耀":
        # 贵族等级数字写法归一为原站的 V 前缀选项，如「贵族等级10」→ V10。
        level = re.fullmatch(r"贵族(?:等级)?\s*([0-9]{1,2})", word)
        if level and int(level.group(1)) <= 10:
            names.add(f"v{int(level.group(1))}")
    choices = {}
    heroes = {}
    aliases = matching.star_aliases(entries) if game == "王者荣耀" else {}
    star = matching.resolve_star(word, aliases) if game == "王者荣耀" else None
    if star:
        names.add(_key(star))
    is_hero = game == "王者荣耀" and any(
        e.get("type") == "hero" and word in (e.get("alias"), e.get("canonical")) for e in entries)
    rule = matching.number_filter(word, game)
    for parent in properties:
        if star and parent.get("title") != "星元皮肤":
            continue
        display = parent.get("display")
        if display == "INPUT" and parent.get("method") == "NUMBER":
            heading = str(parent.get("title") or "")
            if rule:
                if rule.title == heading and parent.get("puid") and parent.get("type"):
                    return dict(p_uid=parent["puid"], v_uid=rule.site_value(), method="NUMBER", type=parent["type"])
                continue
            if heading and parent.get("puid") and parent.get("type"):
                stem = re.escape(heading.removesuffix("数"))
                lower = re.fullmatch(stem + r"数?\s*(?:至少|不少于|≥)\s*([0-9]{1,8})个?", word)
                span = re.fullmatch(stem + r"数?\s*([0-9]{1,8})\s*(?:到|至|[-~～])\s*([0-9]{1,8})个?", word)
                if lower or (span and int(span[1]) <= int(span[2])):
                    value = f"{int(lower[1])}-" if lower else f"{int(span[1])}-{int(span[2])}"
                    return dict(p_uid=parent["puid"], v_uid=value, method="NUMBER", type=parent["type"])
            continue
        if display not in ("RADIO", "CHECKBOX", "TABS") or not isinstance(parent.get("uniqueId"), str):
            continue
        for group in client.dict_rows(parent.get("groups")) if display == "TABS" else [parent]:
            if not isinstance(group.get("type"), str):
                continue
            for option in client.dict_rows(group.get("options")):
                title, value = option.get("title"), option.get("vuids")
                if not isinstance(title, str) or not isinstance(value, str) or not value:
                    continue
                if star and matching.star_key(star) in aliases:
                    if matching.star_key(title) != matching.star_key(star):
                        continue
                elif names.isdisjoint(_labels(group, title, game)):
                    continue
                query = dict(p_uid=parent["uniqueId"], v_uid=[value], method=parent.get("method"), type=group["type"])
                choices.setdefault(value, query)
                # 部分稀有英雄选项误用国标标识。明确要解锁英雄时，优先使用英雄目录。
                if (is_hero and parent.get("title") == "英雄" and group.get("puid") == "yingxiong"
                        and value.startswith("yingxiong-")):
                    heroes[value] = query
    if heroes:
        choices = heroes
    # 同名不同标识无法唯一定位，不猜归属。热门榜与英雄页中相同的标识只用一次。
    return next(iter(choices.values())) if len(choices) == 1 else None


def _queries(base: dict, filters: FinderFilters, properties: list[dict], entries: list[dict],
             preferences: frozenset[str] = frozenset()) -> list[Query]:
    required = {}
    alternatives = {}
    for word in dict.fromkeys(filters.keywords):
        if word.removeprefix("必须:") in matching.COLLECTION_TERMS or word.startswith("皮肤偏好"):
            continue
        attr = _attribute(word, properties, filters.game or "", entries)
        if word.startswith("必须:") or (word not in preferences and matching.number_filter(word, filters.game)):
            if attr:
                required[word] = attr
        else:
            alternatives[word] = attr

    # 站点同组多选取交集。数量只限制范围，不能用仅满足数量的账号替代已定位的具体要求。
    branches = [{word: attr} for word, attr in alternatives.items() if attr]
    only_numbers = (filters.game == "王者荣耀" and bool(required)
                    and all(attr["method"] == "NUMBER" for attr in required.values()))
    if (not branches or len(branches) < len(alternatives) or (required and not only_numbers)
            or preferences.intersection(alternatives)):
        branches.append({})
    queries = []
    for branch in branches:
        selected = {**required, **branch}
        grouped = {}
        for attr in selected.values():
            key = (attr["p_uid"], attr["type"])
            if key not in grouped:
                grouped[key] = dict(attr)
            elif isinstance(attr["v_uid"], list):
                grouped[key]["v_uid"] = list(dict.fromkeys(grouped[key]["v_uid"] + attr["v_uid"]))
            elif attr["method"] == "NUMBER":
                # 一个数值输入框只接收一次区间，不能丢掉后来的上限或下限。
                bounds = [value.split("-") for value in (grouped[key]["v_uid"], attr["v_uid"])]
                low = max((int(a) for a, _ in bounds if a), default=None)
                high = min((int(b) for _, b in bounds if b), default=None)
                if low is not None and high is not None and low > high:
                    break
                grouped[key]["v_uid"] = matching.NumberFilter("", low, high).site_value()
        else:
            params = dict(base)
            if grouped:
                params["property"] = json.dumps(list(grouped.values()), ensure_ascii=False, separators=(",", ":"))
            queries.append(Query(params, frozenset(selected)))
    return queries


def prepare(context: dict, filters: FinderFilters, entries: list[dict],
            preferences: frozenset[str] = frozenset()) -> tuple[list[Query], bool]:
    """只按目标游戏读取一次所需目录，未识别到的条件仍交给本地匹配。"""
    base = {}
    for name, amount in (("price_start", filters.price_min), ("price_end", filters.price_max)):
        if amount is not None:
            value = Decimal(str(amount))
            if value.is_finite() and value >= 0:
                base[name] = format(value.normalize(), "f")
    if not context.get("game_id"):
        return [Query(base)], False
    degraded = False
    if filters.platform:
        try:
            area = _named(_directory(SERVERS, context), filters.platform)
            if area:
                base["area_id"] = area["id"]
                server = _named(client.dict_rows(area.get("servers")), filters.region)
                if server:
                    base["server_id"] = server["id"]
        except client.FinderUpstreamError:
            degraded = True
    properties = []
    if any(w.removeprefix("必须:") not in matching.COLLECTION_TERMS and not w.startswith("皮肤偏好")
           for w in filters.keywords):
        try:
            properties = _directory(PROPERTIES, {**context, "show_search": 1})
        except client.FinderUpstreamError:
            degraded = True
    return _queries(base, filters, properties, entries, preferences) if properties else [Query(base)], degraded
