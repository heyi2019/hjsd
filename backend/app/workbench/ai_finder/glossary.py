"""AI 找号简称库：把游戏黑话/皮肤简称映射为标准词。

落库复用 option_sets 的 JSON options 字段（code=AI_FINDER_GLOSSARY），
不改 ORM、不加迁移。生效点有两处：
  1. 解析阶段：把简称对照注入 DeepSeek system prompt，让 AI 输出标准词；
  2. 匹配阶段：把关键词按词库做 alias↔canonical 双向扩展，降级切词也能命中。
"""
from __future__ import annotations

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.options import OptionSet
from app.shared.audit import record_audit

CODE = "AI_FINDER_GLOSSARY"
MAX_ENTRIES = 500
PROMPT_LIMIT = 50

# 首次使用（库中无记录）时的种子词。用户保存后即以其为准，清空保存也会落库为空。
SEED_ENTRIES: list[dict] = [
    {"alias": "瑶瑶", "canonical": "瑶", "game": "王者荣耀", "type": "hero"},
    {"alias": "猴子", "canonical": "孙悟空", "game": "王者荣耀", "type": "hero"},
    {"alias": "鲁班", "canonical": "鲁班七号", "game": "王者荣耀", "type": "hero"},
    {"alias": "天鹅", "canonical": "天鹅之梦", "game": "王者荣耀", "type": "skin"},
    {"alias": "凤求凰", "canonical": "凤求凰", "game": "王者荣耀", "type": "skin"},
    {"alias": "至尊宝", "canonical": "至尊宝", "game": "王者荣耀", "type": "skin"},
    {"alias": "全皮", "canonical": "皮肤", "game": "", "type": "term"},
    {"alias": "荣耀贵族", "canonical": "贵族", "game": "", "type": "term"},
    {"alias": "典藏", "canonical": "荣耀典藏", "game": "", "type": "term"},
    {"alias": "段位高", "canonical": "段位", "game": "", "type": "term"},
]


class GlossaryEntry(BaseModel):
    alias: str = Field(min_length=1, max_length=50, description="简称/黑话")
    canonical: str = Field(min_length=1, max_length=50, description="标准词")
    game: str = Field(default="", max_length=50, description="适用游戏，空为通用")
    type: str = Field(default="term", max_length=20, description="分类：hero/skin/term")


class GlossaryIn(BaseModel):
    entries: list[GlossaryEntry] = Field(max_length=MAX_ENTRIES)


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
    return [item for item in raw if isinstance(item, dict) and item.get("alias") and item.get("canonical")]


def save(db: Session, entries: list[GlossaryEntry], actor: str) -> list[dict]:
    """全量替换词库并留审计。"""
    value = _normalize(entries)
    db.execute(insert(OptionSet).values(
        code=CODE, label="AI 找号简称库", group="SYSTEM", editable=False,
        options=[], created_by=actor, updated_by=actor,
    ).on_conflict_do_nothing(index_elements=["code"]))
    row = db.scalar(select(OptionSet).where(OptionSet.code == CODE)
                    .with_for_update().execution_options(populate_existing=True))
    before = list(row.options or [])
    row.options = value
    row.updated_by = actor
    record_audit(db, action="OPTION_SET_UPDATE", entity_type="ai_finder_glossary",
                 entity_id=CODE, actor=actor, before={"entries": before}, after={"entries": value})
    db.flush()
    return value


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


def prompt_hint(entries: list[dict]) -> str:
    """拼进 DeepSeek system prompt 的简称对照段。"""
    usable = [item for item in entries if item.get("alias") and item.get("canonical")][:PROMPT_LIMIT]
    if not usable:
        return ""
    lines = ["已知简称对照表：用户用简称时，请在 keywords 中输出对应的标准词。"]
    lines.extend(
        f"- {item['alias']} → {item['canonical']}" + (f"（{item['game']}）" if item.get("game") else "")
        for item in usable
    )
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
    """保存前的业务校验：简称与标准词不能为空、不能自映射、alias 不重复。"""
    seen: set[str] = set()
    for entry in payload.entries:
        alias = entry.alias.strip()
        canonical = entry.canonical.strip()
        if not alias or not canonical:
            raise Validation("简称和标准词都不能为空")
        if alias == canonical:
            raise Validation(f"简称与标准词相同，无需登记：{alias}")
        if alias in seen:
            raise Validation(f"简称重复：{alias}")
        seen.add(alias)
