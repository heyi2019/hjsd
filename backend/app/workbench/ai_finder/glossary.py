"""AI 找号简称库：把游戏黑话/皮肤简称映射为标准词。

落库复用 option_sets 的 JSON options 字段（code=AI_FINDER_GLOSSARY），
不改 ORM、不加迁移。生效点有两处：
  1. 解析阶段：把简称对照注入 DeepSeek system prompt，让 AI 输出标准词；
  2. 匹配阶段：把关键词按词库做 alias↔canonical 双向扩展，降级切词也能命中。

词条层级：游戏 → 英雄/道具（同级）→ 皮肤。皮肤用 hero 字段记录所属英雄的
标准名，仅在 type=skin 时有意义；该归属会注入 prompt 帮助 AI 理解「某英雄的皮肤」。
"""
from __future__ import annotations

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from app.core.errors import Validation
from app.domain.options import OptionSet
from app.shared.audit import record_audit

CODE = "AI_FINDER_GLOSSARY"
CANDIDATE_CODE = "AI_FINDER_GLOSSARY_CANDIDATES"
MAX_ENTRIES = 500
MAX_CANDIDATES = 100
PROMPT_LIMIT = 50

# 首次使用（库中无记录）时的种子词。用户保存后即以其为准，清空保存也会落库为空。
# 按「英雄 / 道具 / 皮肤」分组，皮肤用 hero 记录所属英雄，供三级联动与 prompt 归属使用。
SEED_ENTRIES: list[dict] = [
    # —— 通用词（不限游戏）——
    {"alias": "全皮", "canonical": "皮肤", "game": "", "type": "term", "hero": ""},
    {"alias": "荣耀贵族", "canonical": "贵族", "game": "", "type": "term", "hero": ""},
    {"alias": "典藏", "canonical": "荣耀典藏", "game": "", "type": "term", "hero": ""},
    {"alias": "段位高", "canonical": "段位", "game": "", "type": "term", "hero": ""},

    # —— 王者荣耀 · 英雄（别名 → 标准英雄名）——
    {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "猴子", "canonical": "孙悟空", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "大圣", "canonical": "孙悟空", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "鲁班", "canonical": "鲁班七号", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "小鲁班", "canonical": "鲁班七号", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "昭君", "canonical": "王昭君", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "香香", "canonical": "孙尚香", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "大小姐", "canonical": "孙尚香", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "乔乔", "canonical": "小乔", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "太白", "canonical": "李白", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "孔明", "canonical": "诸葛亮", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "子龙", "canonical": "赵云", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "云长", "canonical": "关羽", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "木兰", "canonical": "花木兰", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "荆轲", "canonical": "阿轲", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "东皇", "canonical": "东皇太一", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "守约", "canonical": "百里守约", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "玄策", "canonical": "百里玄策", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "马可", "canonical": "马可波罗", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "宫本", "canonical": "宫本武藏", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "露露", "canonical": "娜可露露", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "火舞", "canonical": "不知火舞", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "元芳", "canonical": "李元芳", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "婉儿", "canonical": "上官婉儿", "game": "王者荣耀", "type": "hero", "hero": ""},
    {"alias": "二郎神", "canonical": "杨戬", "game": "王者荣耀", "type": "hero", "hero": ""},

    # —— 王者荣耀 · 道具（简称/黑话 → 标准词）——
    {"alias": "五级铭文", "canonical": "铭文", "game": "王者荣耀", "type": "item", "hero": ""},
    {"alias": "皮碎", "canonical": "皮肤碎片", "game": "王者荣耀", "type": "item", "hero": ""},
    {"alias": "英碎", "canonical": "英雄碎片", "game": "王者荣耀", "type": "item", "hero": ""},
    {"alias": "水晶", "canonical": "荣耀水晶", "game": "王者荣耀", "type": "item", "hero": ""},
    {"alias": "通行证", "canonical": "战令", "game": "王者荣耀", "type": "item", "hero": ""},
    {"alias": "贵族分", "canonical": "贵族积分", "game": "王者荣耀", "type": "item", "hero": ""},

    # —— 王者荣耀 · 皮肤（简称 → 标准皮肤名，hero = 所属英雄）——
    {"alias": "天鹅", "canonical": "天鹅之梦", "game": "王者荣耀", "type": "skin", "hero": "小乔"},
    {"alias": "凤求凰", "canonical": "凤求凰", "game": "王者荣耀", "type": "skin", "hero": "李白"},
    {"alias": "至尊宝", "canonical": "至尊宝", "game": "王者荣耀", "type": "skin", "hero": "孙悟空"},
    {"alias": "美猴王", "canonical": "美猴王", "game": "王者荣耀", "type": "skin", "hero": "孙悟空"},
    {"alias": "女仆咖啡", "canonical": "女仆咖啡", "game": "王者荣耀", "type": "skin", "hero": "妲己"},
    {"alias": "仲夏夜", "canonical": "仲夏夜之梦", "game": "王者荣耀", "type": "skin", "hero": "貂蝉"},
    {"alias": "闭月", "canonical": "闭月", "game": "王者荣耀", "type": "skin", "hero": "貂蝉"},
    {"alias": "凤凰于飞", "canonical": "凤凰于飞", "game": "王者荣耀", "type": "skin", "hero": "王昭君"},
    {"alias": "千年之狐", "canonical": "千年之狐", "game": "王者荣耀", "type": "skin", "hero": "李白"},
    {"alias": "白龙吟", "canonical": "白龙吟", "game": "王者荣耀", "type": "skin", "hero": "韩信"},
    {"alias": "飞衡", "canonical": "飞衡", "game": "王者荣耀", "type": "skin", "hero": "韩信"},
    {"alias": "龙胆", "canonical": "龙胆", "game": "王者荣耀", "type": "skin", "hero": "赵云"},
    {"alias": "引擎之心", "canonical": "引擎之心", "game": "王者荣耀", "type": "skin", "hero": "赵云"},
    {"alias": "冰锋战神", "canonical": "冰锋战神", "game": "王者荣耀", "type": "skin", "hero": "关羽"},
    {"alias": "水晶猎龙者", "canonical": "水晶猎龙者", "game": "王者荣耀", "type": "skin", "hero": "花木兰"},
    {"alias": "青龙志", "canonical": "青龙志", "game": "王者荣耀", "type": "skin", "hero": "铠"},
    {"alias": "末日机甲", "canonical": "末日机甲", "game": "王者荣耀", "type": "skin", "hero": "孙尚香"},
    {"alias": "水果甜心", "canonical": "水果甜心", "game": "王者荣耀", "type": "skin", "hero": "孙尚香"},
    {"alias": "电玩小子", "canonical": "电玩小子", "game": "王者荣耀", "type": "skin", "hero": "鲁班七号"},
    {"alias": "星空梦想", "canonical": "星空梦想", "game": "王者荣耀", "type": "skin", "hero": "鲁班七号"},
    {"alias": "朱雀志", "canonical": "朱雀志", "game": "王者荣耀", "type": "skin", "hero": "百里守约"},
    {"alias": "魔法小厨娘", "canonical": "魔法小厨娘", "game": "王者荣耀", "type": "skin", "hero": "安琪拉"},
    {"alias": "功夫厨神", "canonical": "功夫厨神", "game": "王者荣耀", "type": "skin", "hero": "程咬金"},
    {"alias": "乱世虎臣", "canonical": "乱世虎臣", "game": "王者荣耀", "type": "skin", "hero": "张飞"},
    {"alias": "遇见神鹿", "canonical": "遇见神鹿", "game": "王者荣耀", "type": "skin", "hero": "瑶"},
    {"alias": "超时空战士", "canonical": "超时空战士", "game": "王者荣耀", "type": "skin", "hero": "狄仁杰"},
    {"alias": "暗影游猎", "canonical": "暗影游猎", "game": "王者荣耀", "type": "skin", "hero": "马可波罗"},
    {"alias": "云霓雀翎", "canonical": "云霓雀翎", "game": "王者荣耀", "type": "skin", "hero": "虞姬"},
]


class GlossaryEntry(BaseModel):
    alias: str = Field(min_length=1, max_length=50, description="简称/黑话")
    canonical: str = Field(min_length=1, max_length=50, description="标准词")
    game: str = Field(default="", max_length=50, description="适用游戏，空为通用")
    type: str = Field(default="term", max_length=20, description="分组：game/hero/skin/item（term=旧通用词兼容）")
    hero: str = Field(default="", max_length=50, description="所属英雄标准名，仅皮肤(type=skin)有意义")


class GlossaryIn(BaseModel):
    entries: list[GlossaryEntry] = Field(max_length=MAX_ENTRIES)


class CandidateIn(BaseModel):
    """搜索改写学到的候选：alias 是用户原词，canonical 是改写后找到结果的词。"""
    alias: str = Field(min_length=1, max_length=50)
    canonical: str = Field(min_length=1, max_length=50)
    game: str = Field(default="", max_length=50)
    type: str = Field(default="term", max_length=20, description="分组：game/hero/skin/item（term=旧通用词兼容）")
    hero: str = Field(default="", max_length=50, description="所属英雄标准名，仅皮肤(type=skin)有意义")


class CandidateDecision(BaseModel):
    alias: str = Field(min_length=1, max_length=50)
    game: str = Field(default="", max_length=50)


class SupplementIn(BaseModel):
    """AI 补充请求：按筛选层级批量生成训练词。

    scope=subject（只选游戏）→ 生成英雄/道具；
    scope=skin（选了英雄）→ 生成 hero 名下的皮肤。
    """
    game: str = Field(min_length=1, max_length=50)
    limit: int = Field(default=10, ge=1, le=50)
    scope: str = Field(default="subject", max_length=20)
    hero: str = Field(default="", max_length=50)


def _option_row(db: Session, code: str, label: str, actor: str) -> OptionSet:
    """取并锁定 option_set 行，不存在则先插入空行。"""
    db.execute(insert(OptionSet).values(
        code=code, label=label, group="SYSTEM", editable=False,
        options=[], created_by=actor, updated_by=actor,
    ).on_conflict_do_nothing(index_elements=["code"]))
    return db.scalar(select(OptionSet).where(OptionSet.code == code)
                     .with_for_update().execution_options(populate_existing=True))


def _normalize(entries: list[GlossaryEntry]) -> list[dict]:
    """归一化：去首尾空白、按 alias 去重（保留首次），限制条数。"""
    seen: set[str] = set()
    result: list[dict] = []
    for entry in entries:
        alias = entry.alias.strip()
        canonical = entry.canonical.strip()
        if not alias or alias in seen:
            continue
        seen.add(alias)
        result.append({
            "alias": alias,
            "canonical": canonical,
            "game": entry.game.strip(),
            "type": entry.type.strip() or "term",
            "hero": entry.hero.strip() if entry.type.strip() == "skin" else "",
        })
        if len(result) >= MAX_ENTRIES:
            break
    return result


def load(db: Session) -> list[dict]:
    """读取词库；尚无记录时返回种子词（不落库，保存才落库）。"""
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE))
    if row is None:
        return [dict(item) for item in SEED_ENTRIES]
    raw = row.options or []
    # 兼容历史数据：旧词条无 hero 字段时补空串，避免前端 undefined。
    return [
        {**item, "hero": str(item.get("hero") or "")}
        for item in raw
        if isinstance(item, dict) and item.get("alias") and item.get("canonical")
    ]


def save(db: Session, entries: list[GlossaryEntry], actor: str) -> list[dict]:
    """全量替换词库并留审计。"""
    value = _normalize(entries)
    row = _option_row(db, CODE, "AI 找号简称库", actor)
    before = list(row.options or [])
    row.options = value
    row.updated_by = actor
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_finder_glossary",
                 entity_id=CODE, actor=actor, before={"entries": before}, after={"entries": value})
    db.flush()
    return value


SUPPLEMENT_TYPES = {"hero", "skin", "item"}


def merge_entries(
    db: Session, generated: list[dict], game: str, actor: str,
    scope: str = "subject", hero: str = "",
) -> dict:
    """把 AI 生成的词条合并进词库：过滤非法项、按 alias 去重、不覆盖人工词。

    AI 输出不直接信任：只收 hero/skin/item，皮肤必须有归属，alias 不得与
    现有词重复（与 _normalize 的去重口径一致）。并按 scope 二次过滤——
    subject 只收英雄/道具，skin 只收指定英雄名下的皮肤，防 AI 幻觉串类型。
    返回 added/skipped 供界面提示。
    """
    allowed = {"skin"} if scope == "skin" and hero.strip() else {"hero", "item"}
    current = load(db)
    seen = {str(item.get("alias") or "").strip() for item in current}
    merged = [GlossaryEntry(
        alias=str(item["alias"]), canonical=str(item["canonical"]),
        game=str(item.get("game") or ""), type=str(item.get("type") or "term"),
        hero=str(item.get("hero") or ""),
    ) for item in current]
    added = 0
    skipped = 0
    for item in generated:
        if not isinstance(item, dict):
            skipped += 1
            continue
        alias = str(item.get("alias") or "").strip()
        canonical = str(item.get("canonical") or "").strip()
        type_ = str(item.get("type") or "").strip()
        if (not alias or not canonical or len(alias) > 50 or len(canonical) > 50
                or type_ not in allowed or alias in seen):
            skipped += 1
            continue
        # skin 范围：AI 必须明确标注归属且等于请求的英雄，否则跳过（不信任、不纠正）。
        final_hero = hero.strip() if type_ == "skin" else ""
        if type_ == "skin":
            ai_hero = str(item.get("hero") or "").strip()
            if ai_hero != hero.strip():
                skipped += 1
                continue
        if alias == canonical and (type_ != "skin" or not final_hero):
            skipped += 1
            continue
        seen.add(alias)
        merged.append(GlossaryEntry(alias=alias, canonical=canonical, game=game,
                                    type=type_, hero=final_hero))
        added += 1
        if len(merged) >= MAX_ENTRIES:
            break
    saved = save(db, merged, actor)
    return {"entries": saved, "added": added, "skipped": skipped}


def scope_entries(entries: list[dict], game: str | None) -> list[dict]:
    """按游戏取词：通用词（game 为空）+ 当前游戏的专属词。

    game 为 None 时返回全部，用于解析阶段（此时尚未确定游戏）。
    """
    if not game:
        return list(entries)
    target = game.strip().lower()
    return [
        item for item in entries
        if not str(item.get("game") or "").strip()
        or str(item.get("game") or "").strip().lower() == target
    ]


def prompt_hint(entries: list[dict], requirement: str = "") -> str:
    """优先提示需求中出现的词，再用其他词补足提示额度。"""
    usable = [item for item in entries if item.get("alias") and item.get("canonical")]
    text = requirement.casefold()
    if text:
        def mentioned(item: dict) -> bool:
            return any(str(item.get(key) or "").strip().casefold() in text
                       for key in ("alias", "canonical") if str(item.get(key) or "").strip())

        usable.sort(key=lambda item: not mentioned(item))
    usable = usable[:PROMPT_LIMIT]
    if not usable:
        return ""
    lines = [
        "已知简称对照表：用户用简称时，请在 keywords 中输出对应的标准词。",
        "皮肤归属：某英雄的皮肤可以用「英雄名+皮肤名」描述，请用标准词输出。",
    ]
    for item in usable:
        line = f"- {item['alias']} → {item['canonical']}"
        tags: list[str] = []
        if str(item.get("type") or "") == "skin" and item.get("hero"):
            tags.append(f"{item['hero']}的皮肤")
        if item.get("game"):
            tags.append(str(item["game"]))
        if tags:
            line += f"（{'，'.join(tags)}）"
        lines.append(line)
    return "\n".join(lines)


def expand_term(keyword: str, entries: list[dict]) -> list[str]:
    """把一个关键词按词库双向扩展为同义词列表（含原词）。"""
    needle = keyword.strip().lower()
    if not needle:
        return []
    forms = [needle]
    for item in entries:
        alias = str(item.get("alias") or "").strip().lower()
        canonical = str(item.get("canonical") or "").strip().lower()
        if not alias or not canonical:
            continue
        if needle == alias:
            forms.append(canonical)
        elif needle == canonical:
            forms.append(alias)
    # 保序去重
    return list(dict.fromkeys(forms))


def validate_payload(payload: GlossaryIn) -> None:
    """保存前的业务校验：简称与标准词不能为空、不能自映射、alias 不重复。

    例外：皮肤（type=skin）允许 alias==canonical 且已填所属英雄——此时这条词
    登记的是「标准皮肤名 → 所属英雄」的归属关系（如 凤求凰 → 李白的皮肤），
    用于 prompt 注入，不是无意义的自映射。
    """
    seen: set[str] = set()
    for entry in payload.entries:
        alias = entry.alias.strip()
        canonical = entry.canonical.strip()
        if not alias or not canonical:
            raise Validation("简称和标准词都不能为空")
        skin_ownership = entry.type.strip() == "skin" and bool(entry.hero.strip())
        if alias == canonical and not skin_ownership:
            raise Validation(f"简称与标准词相同，无需登记：{alias}")
        if alias in seen:
            raise Validation(f"简称重复：{alias}")
        seen.add(alias)


def load_candidates(db: Session) -> list[dict]:
    """读取待确认的改写候选（由前端上报，人工采纳后才进正式词库）。"""
    row = db.scalar(select(OptionSet).where(OptionSet.code == CANDIDATE_CODE))
    if row is None:
        return []
    return [
        {**item, "hero": str(item.get("hero") or "")}
        for item in (row.options or [])
        if isinstance(item, dict) and item.get("alias") and item.get("canonical")
    ]


def suggest(db: Session, payload: CandidateIn, actor: str) -> list[dict]:
    """上报候选；同 (alias, game) 累加命中次数，标准词以后报的为准。"""
    alias = payload.alias.strip()
    canonical = payload.canonical.strip()
    game = payload.game.strip()
    type_ = payload.type.strip() or "term"
    hero = payload.hero.strip() if type_ == "skin" else ""
    if not alias or not canonical or alias == canonical:
        raise Validation("候选简称与标准词不能为空且不能相同")
    row = _option_row(db, CANDIDATE_CODE, "AI 找号简称候选", actor)
    items = [item for item in (row.options or []) if isinstance(item, dict)]
    exists = False
    for item in items:
        if (str(item.get("alias") or ""), str(item.get("game") or "")) == (alias, game):
            item["canonical"] = canonical
            item["type"] = type_
            item["hero"] = hero
            item["hits"] = int(item.get("hits") or 0) + 1
            exists = True
            break
    if not exists:
        items.append({"alias": alias, "canonical": canonical, "game": game,
                      "type": type_, "hero": hero, "hits": 1})
    row.options = items[-MAX_CANDIDATES:]
    flag_modified(row, "options")  # 原地改了嵌套 dict，必须显式标记 JSONB 已变更
    row.updated_by = actor
    if not exists:  # 重复上报只累加次数，不重复写审计
        record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_finder_glossary_candidate",
                     entity_id=CANDIDATE_CODE, actor=actor,
                     after={"alias": alias, "canonical": canonical, "game": game})
    db.flush()
    return list(row.options)


def _candidate_key(payload: CandidateDecision) -> tuple[str, str]:
    return payload.alias.strip(), payload.game.strip()


def accept(db: Session, payload: CandidateDecision, actor: str) -> dict:
    """采纳候选：写入正式词库并从候选移除；alias 已存在时不覆盖人工维护的词。"""
    alias, game = _candidate_key(payload)
    row = _option_row(db, CANDIDATE_CODE, "AI 找号简称候选", actor)
    items = [item for item in (row.options or []) if isinstance(item, dict)]
    target = next((item for item in items
                   if (str(item.get("alias") or ""), str(item.get("game") or "")) == (alias, game)), None)
    if target is None:
        raise Validation("候选不存在或已被处理")
    row.options = [item for item in items if item is not target]
    flag_modified(row, "options")
    db.flush()

    entries = load(db)
    if not any(str(item.get("alias") or "") == alias and str(item.get("game") or "") == game
               for item in entries):
        entries = entries + [{
            "alias": alias, "canonical": str(target.get("canonical") or ""),
            "game": game, "type": str(target.get("type") or "term"),
            "hero": str(target.get("hero") or ""),
        }]
    payload_entries = [GlossaryEntry(
        alias=str(item["alias"]), canonical=str(item["canonical"]),
        game=str(item.get("game") or ""), type=str(item.get("type") or "term"),
        hero=str(item.get("hero") or ""),
    ) for item in entries]
    saved = save(db, payload_entries, actor)
    return {"entries": saved, "candidates": row.options}


def dismiss(db: Session, payload: CandidateDecision, actor: str) -> list[dict]:
    """忽略候选：只从候选移除，不动正式词库。"""
    alias, game = _candidate_key(payload)
    row = _option_row(db, CANDIDATE_CODE, "AI 找号简称候选", actor)
    items = [item for item in (row.options or []) if isinstance(item, dict)]
    remaining = [
        item for item in items
        if (str(item.get("alias") or ""), str(item.get("game") or "")) != (alias, game)
    ]
    if len(remaining) == len(items):
        raise Validation("候选不存在或已被处理")
    row.options = remaining
    flag_modified(row, "options")
    row.updated_by = actor
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_finder_glossary_candidate",
                 entity_id=CANDIDATE_CODE, actor=actor,
                 before={"candidates": items}, after={"candidates": remaining})
    db.flush()
    return remaining
