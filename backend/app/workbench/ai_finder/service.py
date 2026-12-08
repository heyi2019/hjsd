"""AI 找号编排：自然语言 → 结构化条件 → 拉商品 → 过滤 → 结果。

分层：依赖 settings.ai_configuration 读取 DeepSeek 密钥（workbench → settings 合法），
依赖本域 client 调外部接口。不写库、不产生审计（纯查询）。
"""
from __future__ import annotations

import json
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
from decimal import Decimal, InvalidOperation
from typing import Any, Callable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.options import OptionSet
from app.settings.ai_configuration import CODE as AI_CONFIG_CODE, cipher
from app.workbench.ai_finder import client, glossary, image_proxy, samples
from app.workbench.ai_finder.schemas import FinderDetailOut, FinderFilters, FinderItem, PropertyPair

DEEPSEEK_URL = "https://api.deepseek.com/chat/completions"
LLM_MAX_ATTEMPTS = 3
MAX_PAGES = 8
PAGE_SIZE = 20
SCAN_CAP = MAX_PAGES * PAGE_SIZE


def _build_deepseek_ssl_context() -> ssl.SSLContext:
    """DeepSeek 前的网关会断连 Python urllib 默认 TLS 握手（实测 SSL EOF 约 60%）。

    锁死 TLS 1.2 + ALPN http/1.1 模拟 curl 指纹，实测成功率 10/10（默认 3/10）。
    """
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_default_certs()
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.maximum_version = ssl.TLSVersion.TLSv1_2
    context.set_alpn_protocols(["http/1.1"])
    return context


# 绕过进程继承的代理（详见 client.call_api 注释），并加固 TLS 握手避免随机 422。
_LLM_OPENER = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    urllib.request.HTTPSHandler(context=_build_deepseek_ssl_context()),
)

FILTER_SYSTEM_PROMPT = """你是游戏账号选号助手。把用户的找号要求解析为 JSON，字段：
- game: 游戏名字符串（保留用户原文，如"王者荣耀"）
- platform: 平台，取值只能是 安卓QQ/安卓微信/苹果QQ/苹果微信 之一或 null
- region: 区服名字符串或 null
- price_min / price_max: 数字（元）或 null
- keywords: 账号描述中期望出现的关键词数组（如 ["皮肤多","有武则天","实名不可修改"]），最多 6 项
- exclude_keywords: 账号描述中不希望出现的关键词数组，最多 4 项
找号语境中单独说“二次”指二次人脸验证，与实名是否可改分别理解；不要二次应排除“二次人脸”，可以二次或二次无所谓表示不限制，明确提到二次实名时按原意保留。
只输出 JSON，不要解释。保留“皮肤多”等模糊要求，不要自行添加数量门槛；用户明确说至少 500 个皮肤时写成“皮肤至少500个”。示例：输入"王者安卓QQ 3000以内 皮肤多 不要实名可改" → {"game":"王者荣耀","platform":"安卓QQ","region":null,"price_min":null,"price_max":3000,"keywords":["皮肤多"],"exclude_keywords":["实名可改"]}"""


def _load_llm(db: Session) -> tuple[str, str] | None:
    """读取已配置的 DeepSeek 密钥与模型；未配置返回 None。"""
    row = db.scalar(select(OptionSet).where(OptionSet.code == AI_CONFIG_CODE))
    if row is None or not row.description:
        return None
    try:
        api_key = cipher().decrypt(row.description.encode()).decode()
    except Exception:
        return None
    return api_key, row.label or "deepseek-flash"


def _call_llm_json(
    db: Session,
    system_prompt: str,
    user_prompt: str,
    max_tokens: int = 500,
    validate: Callable[[dict], Any] | None = None,
) -> Any | None:
    """调用 DeepSeek 返回 JSON 对象；未配置或最终失败返回 None。

    DeepSeek 偶发返回空 content（实测 5 次中 2 次），故对空响应/JSON 异常做
    短重试，最多 LLM_MAX_ATTEMPTS 次。validate 在循环内执行，格式不合格也重试。
    """
    llm = _load_llm(db)
    if llm is None:
        return None
    api_key, model = llm
    payload_body = {
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ],
        "max_tokens": max_tokens,
        "stream": False,
        "response_format": {"type": "json_object"},
    }
    for _ in range(LLM_MAX_ATTEMPTS):
        request = urllib.request.Request(
            DEEPSEEK_URL,
            data=json.dumps(payload_body).encode(),
            method="POST",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
        )
        try:
            with _LLM_OPENER.open(request, timeout=20) as response:
                payload = json.loads(response.read(65536))
            if payload['choices'][0].get('finish_reason') == 'length':
                current_limit = payload_body['max_tokens']
                payload_body['max_tokens'] = max(current_limit, min(current_limit * 2, 4000))
                continue
            content = payload["choices"][0]["message"]["content"]
            if not content or not content.strip():
                continue  # 上游偶发空响应，重试
            raw = json.loads(content)
            if not isinstance(raw, dict):
                continue
            return validate(raw) if validate else raw
        except Exception:
            continue  # 网络/格式异常，重试；耗尽后由调用方降级
    return None


def _preserve_skin_intent(result: FinderFilters, requirement: str) -> None:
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
        if any(form in clause for clause in clauses for form in _keyword_forms(word, entries) if len(form) >= 2):
            result.keywords[index] = f'必须:{word}'


def _preserve_face_intent(result: FinderFilters, requirement: str) -> None:
    parts = re.split(r"[，,；;。]", requirement)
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


def parse_with_ai(db: Session, requirement: str, entries: list[dict] | None = None, *, include_training_examples: bool = True) -> FinderFilters | None:
    """调用 DeepSeek 解析要求；失败返回 None 由调用方降级。"""
    system_prompt = FILTER_SYSTEM_PROMPT
    hint = glossary.prompt_hint(entries or [], requirement)
    if hint:
        system_prompt = f"{system_prompt}\n\n{hint}"
    examples = samples.prompt_examples(samples.load(db), requirement) if db is not None and include_training_examples else ""
    if examples:
        system_prompt = f"{system_prompt}\n\n{examples}"
    result = _call_llm_json(db, system_prompt, requirement, validate=FinderFilters.model_validate)
    if isinstance(result, FinderFilters):
        _preserve_skin_intent(result, requirement)
        _preserve_face_intent(result, requirement)
        _preserve_required_intent(result, requirement, entries)
    return result if isinstance(result, FinderFilters) else None


SUPPLEMENT_SYSTEM_PROMPT = """你是游戏账号交易训练词典的构建助手。按用户给出的游戏名，生成该游戏账号交易常用的简称对照，只输出 JSON：
{"entries":[{"alias":"简称或黑话","canonical":"标准词","type":"hero或skin或item","hero":"所属英雄标准名"}]}
规则：
- type 只能是 __TYPES__ 之一，不要输出其他类型。
- hero 只对 skin 有意义，皮肤必须填写所属英雄的标准名（如「凤求凰」填「李白」）。
- alias 与 canonical 尽量不同；皮肤若用标准名作 alias，hero 必须填写。
- __EXTRA__
- 只输出 JSON，不要解释，最多 __LIMIT__ 条。"""


def supplement_with_ai(
    db: Session, game: str, limit: int = 20, scope: str = "subject", hero: str = "",
) -> list[dict] | None:
    """让 AI 按筛选层级生成训练词候选；未配置或生成失败返回 None。

    scope=subject（只选游戏）→ 英雄/道具；scope=skin（选了英雄）→ 该英雄的皮肤。
    把该游戏已有训练词注入 prompt 避免重复生成；生成结果不在此处写库，
    交由 glossary.merge_entries 过滤非法项与去重后再落库。
    """
    is_skin = scope == "skin" and bool(hero.strip())
    if is_skin:
        types_rule = "skin"
        extra = f"本次只生成「{hero.strip()}」名下的皮肤（type 固定为 skin，hero 固定为「{hero.strip()}」），不要生成英雄或道具。"
    else:
        types_rule = "hero、item"
        extra = "本次只生成英雄（hero）和道具（item），不要生成皮肤（skin）。"
    scoped = glossary.scope_entries(glossary.load(db), game)
    # 只注入「训练词」（已登记的简称）：训练词跳过，标准词不算训练词、不跳过——
    # 指向已有标准词的新简称仍是有效样本，不该被 prompt 拦下。
    # 皮肤范围下只注入该英雄名下的皮肤训练词，避免用其他英雄的词挤占生成额度。
    if is_skin:
        known_items = [item for item in scoped
                       if item.get("type") == "skin" and item.get("hero") == hero.strip()]
    else:
        known_items = [item for item in scoped if item.get("type") in ("hero", "item")]
    known = "、".join(dict.fromkeys(
        str(item.get("alias") or "") for item in known_items if item.get("alias")
    )) or "（无）"
    # 不能用 str.format：prompt 内的 JSON 示例花括号会被当成占位符（曾致 500）。
    system_prompt = (SUPPLEMENT_SYSTEM_PROMPT
                     .replace("__TYPES__", types_rule)
                     .replace("__EXTRA__", extra)
                     .replace("__LIMIT__", str(limit))
                     + f"\n训练库已有训练词（简称），这些词跳过、换其他词生成：{known}")
    # 该模型会先输出大量 reasoning_tokens（实测 20 条约 2300），max_tokens 太小
    # 会把 JSON 截断导致解析失败。4000 留足思考+正文空间。
    user_prompt = (f"游戏：{game}，英雄：{hero.strip()}" if is_skin else f"游戏：{game}")
    raw = _call_llm_json(db, system_prompt, user_prompt, max_tokens=4000)
    if raw is None:
        return None
    entries = raw.get("entries")
    return entries if isinstance(entries, list) else None


def parse_fallback(requirement: str) -> FinderFilters:
    """无 AI 时尽量保留明确的游戏、预算、平台和正反向关键词。"""
    text = requirement.strip()
    price_min: float | None = None
    price_max: float | None = None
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
        text = text[:price_range.start()] + " " + text[price_range.end():]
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
        text = text[:bound.start()] + " " + text[bound.end():]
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
        text = text[:minimum.start()] + " " + text[minimum.end():]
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
        text = text[:match.start()] + " " + text[match.end():]
    platform = None
    platform_match = re.search(r"(安卓|苹果)\s*(QQ|微信)", text, re.IGNORECASE)
    if platform_match:
        platform = platform_match.group(1) + platform_match.group(2).replace("qq", "QQ").replace("Qq", "QQ").replace("qQ", "QQ")
        text = text[:platform_match.start()] + " " + text[platform_match.end():]
    game = None
    for name, aliases in (
        ("王者荣耀", ("王者荣耀", "王者")), ("和平精英", ("和平精英",)),
        ("火影忍者", ("火影忍者",)), ("金铲铲之战", ("金铲铲之战",)),
        ("暗区突围", ("暗区突围",)), ("部落冲突", ("部落冲突",)),
        ("第五人格", ("第五人格",)), ("光遇", ("光遇",)),
    ):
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


def _keyword_forms(keyword: str, entries: list[dict] | None = None) -> list[str]:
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


def _skin_count(haystack: str) -> int | None:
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
        count = _skin_count(haystack)
        return count >= minimum if count is not None else None
    for form in _keyword_forms(keyword, entries):
        for match in re.finditer(re.escape(form), haystack):
            prefix = haystack[max(0, match.start() - 6):match.start()]
            if not re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没)\s*$", prefix):
                return True
    return False


def _explicitly_absent(haystack: str, keyword: str, entries: list[dict] | None = None) -> bool:
    """仅在商品明确否认该条件时，认为排除条件已核实。"""
    if keyword.strip() == '二次人脸':
        return _face_status(haystack) is False
    for form in _keyword_forms(keyword, entries):
        for match in re.finditer(re.escape(form), haystack):
            prefix = haystack[max(0, match.start() - 6):match.start()]
            if re.search(r"(?:没有|不包含|不含|不带|未拥有|无|没)\s*$", prefix):
                return True
    return False


def _matches(item: dict, filters: FinderFilters, entries: list[dict] | None = None) -> bool:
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


def _requirement_match(item: dict, filters: FinderFilters, game_resolved: bool, entries: list[dict] | None = None) -> tuple[int | None, list[str], list[str], list[str]]:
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


def _rank_key(item: dict, filters: FinderFilters, game_resolved: bool, entries: list[dict] | None = None) -> tuple:
    """要求命中度越高越靠前；其次按价格从低到高。"""
    score, _, _, unverified = _requirement_match(item, filters, game_resolved, entries)
    try:
        price = Decimal(str(item.get("price") or "0"))
        if not price.is_finite():
            price = Decimal(0)
    except InvalidOperation:
        price = Decimal(0)
    return (bool(unverified), -(score or 0), price)


def search(db: Session, requirement: str, website_url: str, limit: int, confirmed_filters: FinderFilters | None = None) -> tuple[FinderFilters, list[FinderItem], int, int, bool, str | None]:
    """返回 (filters, items, scanned, matched, ai_parsed, notice)。matched 为截断前命中总数。"""
    # 词库在搜索开始时读一次：解析阶段用全量词表（游戏尚未确定），
    # 解析出 filters.game 后收敛到「当前游戏 + 通用」供匹配阶段使用。
    all_entries = glossary.load(db)
    parsed = parse_with_ai(db, requirement, all_entries) if confirmed_filters is None else None
    ai_parsed = parsed is not None
    filters = confirmed_filters if confirmed_filters is not None else (parsed or parse_fallback(requirement))
    notice = None if ai_parsed or confirmed_filters is not None else "AI 未配置或解析失败，已改用关键词匹配"

    games_payload = client.call_api("/api/misc/home/game", {"account_id": client.account_id_from_url(website_url) or "nnOv"})
    games = list((games_payload.get("data") or {}).get("list") or [])
    game_id = _resolve_game_id(games, filters.game)
    if filters.game and filters.game.strip() and game_id is None:
        message = f"无法确认游戏“{filters.game}”，名称可能不存在或对应多个游戏，请修改后重试"
        return filters, [], 0, 0, ai_parsed, f"{notice}；{message}" if notice else message
    canonical_game = next((str(game.get("title") or "") for game in games
                           if str(game.get("id")) == str(game_id)), "") if game_id is not None else ""
    if confirmed_filters is None:
        _preserve_skin_intent(filters, requirement)
        _preserve_face_intent(filters, requirement)
        _preserve_required_intent(filters, requirement, all_entries)
    match_filters = filters.model_copy(update={"game": canonical_game or filters.game})
    entries = glossary.scope_entries(all_entries, match_filters.game)

    account_id = client.account_id_from_url(website_url) or "nnOv"
    raw_items: list[dict] = []
    scanned = 0
    for page in range(1, MAX_PAGES + 1):
        params = {"account_id": account_id, "page": page, "size": PAGE_SIZE}
        if game_id is not None:
            params["game_id"] = str(game_id)
        payload = client.call_api("/api/account/goods/lists", params)
        batch = list((payload.get("data") or {}).get("list") or [])
        scanned += len(batch)
        raw_items.extend(item for item in batch if _matches(item, match_filters, entries))
        if not batch or scanned >= SCAN_CAP:
            break

    raw_items.sort(key=lambda item: _rank_key(item, match_filters, game_id is not None, entries))
    items = []
    for item in raw_items[:limit]:
        score, matched_conditions, missed_conditions, unverified_conditions = _requirement_match(item, match_filters, game_id is not None, entries)
        items.append(FinderItem(
            id=int(item.get("id")),
            title=str(item.get("title") or ""),
            price=str(item.get("price") or ""),
            sub_title=str(item.get("sub_title") or ""),
            skin_count=_skin_count(f"{item.get('title') or ''} {item.get('sub_title') or ''}".lower()),
            image=image_proxy.signed_url((item.get("images") or [None])[0] if item.get("images") else None),
            source_url=_detail_url(website_url, int(item.get("id")), account_id),
            match_score=score,
            matched_conditions=matched_conditions,
            missed_conditions=missed_conditions,
            unverified_conditions=unverified_conditions,
        ))
    return filters, items, scanned, len(raw_items), ai_parsed, notice


def get_detail(item_id: int, website_url: str) -> FinderDetailOut:
    """拉取单个账号的完整详情（结构化属性 + 截图），供弹窗内展示。"""
    account_id = client.account_id_from_url(website_url) or "nnOv"
    payload = client.call_api("/api/account/goods/detail", {"id": item_id, "account_id": account_id})
    data = payload.get("data") or {}
    if not isinstance(data, dict) or not data.get("id"):
        raise client.FinderUpstreamError("选号站未返回该账号详情，可能已下架")

    def pairs(key: str) -> list[PropertyPair]:
        raw = (data.get("propertyDetail") or {}).get(key) or []
        result: list[PropertyPair] = []
        for pair in raw if isinstance(raw, list) else []:
            if isinstance(pair, dict) and pair.get("name"):
                result.append(PropertyPair(name=str(pair["name"]), value=str(pair.get("value") or "-")))
        return result

    screenshots: list[str] = []
    for group in ((data.get("propertyDetail") or {}).get("propertiesInfo") or {}).get("fps") or []:
        if not isinstance(group, dict):
            continue
        for image in ((group.get("gameImage") or {}).get("screenshots") or []):
            if isinstance(image, dict) and image.get("url"):
                screenshots.append(str(image["url"]))
            elif isinstance(image, str):
                screenshots.append(image)
    # 部分账号把截图放在顶层 gameImage
    top_images = ((data.get("propertyDetail") or {}).get("gameImage") or {}).get("screenshots") or []
    for image in top_images:
        value = image.get("url") if isinstance(image, dict) else image
        if value and value not in screenshots:
            screenshots.append(str(value))

    screenshots = [signed for url in screenshots if (signed := image_proxy.signed_url(url))]
    return FinderDetailOut(
        id=int(data["id"]),
        game=str(data.get("game_title") or ""),
        area=str(data.get("area") or ""),
        server=str(data.get("server") or ""),
        price=str(data.get("price") or ""),
        status=str(data.get("status_desc") or ""),
        # 选号站详情接口无 game_nickname 字段；账号名与站点详情页/列表卡片一致，取 area + server。
        title=" ".join(part for part in (str(data.get("area") or ""), str(data.get("server") or "")) if part),
        description=str(data.get("sub_title") or ""),
        cover=image_proxy.signed_url(data.get("first_image") or data.get("image")),
        screenshots=screenshots[:9],
        properties=pairs("basePropertyPairs"),
        safety=pairs("safePropertyPairs"),
        listed_at=data.get("upper_at"),
        source_url=_detail_url(website_url, int(data["id"]), account_id),
    )
