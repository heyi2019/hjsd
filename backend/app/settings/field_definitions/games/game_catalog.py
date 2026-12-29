"""游戏资料维护，按游戏隔离，允许不同英雄拥有同名皮肤。"""
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, Validation
from app.core.schemas import PageOut, RequestModel
from app.domain.foundation import GameCatalogEntry as Entry
from app.shared.audit import record_audit
from app.shared.options.fixed_option_codes import GAME_KNOWLEDGE_CODE
from app.shared.games.game_knowledge import attributes, image_ids, industry_terms
from app.shared.options.option_store import ensure_locked
from .game_types import _get_game_type_or_404, _lock_game_types


Kind = Literal["hero", "skin", "item", "term"]


class CatalogDraft(RequestModel):
    id: int | None = Field(default=None, ge=-2147483647, le=2147483647, strict=True)
    revision: int = Field(default=0, ge=0)
    kind: Kind
    name: str = Field(min_length=1, max_length=100)
    hero_id: int | None = Field(default=None, gt=0)
    aliases: list[str] = Field(default_factory=list, max_length=100)
    rarity: str = Field(default="", max_length=50)
    value_grade: str = Field(default="", max_length=30)
    is_active: bool = Field(default=True, strict=True)


class CatalogEntryOut(BaseModel):
    id: int
    game_id: int
    kind: Kind
    name: str
    hero_id: int | None
    aliases: list[str]
    revision: int
    rarity: str
    value_grade: str
    is_active: bool
    reference_images: list[int]


class CatalogHeroOut(BaseModel):
    id: int
    name: str
    is_active: bool


class CatalogPageOut(PageOut[CatalogEntryOut]):
    counts: dict[str, int]
    heroes: list[CatalogHeroOut]


def snapshot(row: Entry, details: dict, images: list[int]) -> dict:
    base = {key: getattr(row, key) for key in ("id", "game_id", "kind", "name", "hero_id", "aliases", "revision")}
    return dict(base, rarity=details.get("rarity", ""), value_grade=details.get("value_grade", ""),
                is_active=details.get("is_active", True), reference_images=images)


def list_entries(db: Session, game_id: int) -> list[dict]:
    _get_game_type_or_404(db, game_id)
    details, images = attributes(db), image_ids(db, game_id)
    rows = db.scalars(select(Entry).where(Entry.game_id == game_id).order_by(Entry.id))
    records = [snapshot(row, details.get(row.id, {}), images.get(row.id, [])) for row in rows]
    return records + industry_terms(details, game_id)


def catalog_totals(db: Session) -> dict[int, int]:
    totals = dict(db.execute(select(Entry.game_id, func.count()).group_by(Entry.game_id)).all())
    for term in industry_terms(attributes(db), None):
        game_id = term["game_id"]
        totals[game_id] = totals.get(game_id, 0) + 1
    return totals


def catalog_page(db: Session, game_id: int, kind: Kind, limit: int, offset: int, keyword: str, active: bool | None = None) -> dict:
    _get_game_type_or_404(db, game_id)
    details = attributes(db)
    terms = industry_terms(details, game_id)
    game_rows = Entry.game_id == game_id
    counts = dict(db.execute(select(Entry.kind, func.count()).where(game_rows).group_by(Entry.kind)).all())
    counts["term"] = len(terms)
    heroes = [{"id": row.id, "name": row.name, "is_active": details.get(row.id, {}).get("is_active", True)}
              for row in db.execute(select(Entry.id, Entry.name).where(game_rows, Entry.kind == "hero").order_by(Entry.id))]
    names = {hero["id"]: hero["name"] for hero in heroes}
    needle = keyword.strip().lower()
    if active is not None:
        terms = [term for term in terms if term.get("is_active", True) == active]
    if kind == "term":
        matched = [row for row in terms if not needle or any(needle in text.lower() for text in [row["name"], *row["aliases"]])]
        items, total = matched[offset:offset + limit], len(matched)
    else:
        stmt = select(Entry).where(game_rows, Entry.kind == kind).order_by(Entry.id)
        if needle or active is not None:
            selected = []
            total = 0
            for row in db.scalars(stmt.execution_options(yield_per=200)):
                attrs = details.get(row.id, {})
                if active is not None and attrs.get("is_active", True) != active:
                    continue
                fields = (row.name, *(row.aliases or []), attrs.get("rarity"), attrs.get("value_grade"), names.get(row.hero_id))
                if needle and not any(isinstance(text, str) and needle in text.lower() for text in fields):
                    continue
                if offset <= total < offset + limit:
                    selected.append(row)
                total += 1
        else:
            selected = list(db.scalars(stmt.offset(offset).limit(limit)))
            total = counts.get(kind, 0)
        images = image_ids(db, game_id, [row.id for row in selected]) if selected else {}
        items = [snapshot(row, details.get(row.id, {}), images.get(row.id, [])) for row in selected]
    return dict(items=items, total=total, offset=offset, limit=limit, counts=counts, heroes=heroes)


def _save_term(db: Session, game_id: int, draft: CatalogDraft, name: str, aliases: list[str], actor: str) -> dict:
    if draft.rarity.strip() or draft.value_grade.strip():
        raise Validation("行业术语不设置稀有属性或价值等级")
    store = ensure_locked(db, GAME_KNOWLEDGE_CODE, "游戏知识属性", actor)
    details = {item["id"]: item for item in store.options or []}
    terms = industry_terms(details, game_id)
    previous = next((term for term in terms if term["id"] == draft.id), None)
    if draft.id is not None and previous is None:
        raise Validation("本游戏没有对应术语")
    if draft.revision != (previous["revision"] if previous else 0):
        raise Conflict("术语已更新，请刷新后重试")
    if any(term["id"] != draft.id and term["name"].casefold() == name.casefold() for term in terms):
        raise Validation("该术语已存在")
    # 正编号对应 game_catalog_entries，术语使用独立负编号，不与实体或参考图混用。
    entry_id = previous["id"] if previous else min(0, min(details, default=0)) - 1
    active = previous["is_active"] if previous and "is_active" not in draft.model_fields_set else draft.is_active
    result = dict(id=entry_id, game_id=game_id, kind="term", name=name, hero_id=None, aliases=aliases,
                  revision=draft.revision + 1, is_active=active, rarity="", value_grade="", reference_images=[])
    details[entry_id] = result
    store.options = list(details.values())
    store.updated_by = actor
    db.flush()
    record_audit(db, actor=actor, action="GAME_CATALOG_SAVE", entity_type="GameCatalogEntry",
                 entity_id=entry_id, before=previous, after=result)
    return result


def save_entry(db: Session, game_id: int, draft: CatalogDraft, actor: str) -> dict:
    _lock_game_types(db)
    _get_game_type_or_404(db, game_id)
    name = draft.name.strip()
    aliases = list(dict.fromkeys(a.strip() for a in draft.aliases if a.strip() and a.strip() != name))
    if not name or any(len(a) > 100 for a in aliases):
        raise Validation("请填写名称，简称不得超过100字")
    if (draft.kind == "skin") != (draft.hero_id is not None):
        raise Validation("仅皮肤需要指定所属英雄")
    if draft.kind == "term":
        return _save_term(db, game_id, draft, name, aliases, actor)
    if draft.id is not None and draft.id <= 0:
        raise Validation("资料编号无效")
    if draft.hero_id is not None:
        hero = db.get(Entry, draft.hero_id)
        if not hero or hero.game_id != game_id or hero.kind != "hero":
            raise Validation("请选择本游戏的英雄")
    row = db.get(Entry, draft.id, populate_existing=True) if draft.id else None
    if draft.id and (not row or row.game_id != game_id or row.kind != draft.kind):
        raise Validation("资料不存在或类型不匹配")
    if draft.revision != (row.revision if row else 0):
        raise Conflict("资料已更新，请刷新后重试")
    duplicate = db.scalar(select(Entry.id).where(
        Entry.game_id == game_id, Entry.kind == draft.kind, Entry.hero_id == draft.hero_id,
        Entry.name == name, Entry.id != draft.id,
    ))
    if duplicate:
        raise Validation("该名称已存在")
    details = attributes(db).get(row.id, {}) if row else {}
    images = image_ids(db, game_id).get(row.id, []) if row else []
    before = snapshot(row, details, images) if row else None
    if not row:
        row = Entry(game_id=game_id, kind=draft.kind, created_by=actor)
        db.add(row)
    row.name, row.hero_id, row.aliases = name, draft.hero_id, aliases
    row.updated_by, row.revision = actor, draft.revision + 1
    db.flush()
    # 旧版仅提交简称时保留已有资料。扩展属性与主记录共用版本锁和同一笔审计。
    changes = draft.model_dump(include={"is_active", "rarity", "value_grade"}, exclude_unset=True)
    updated = {**details, **{k: v.strip() if isinstance(v, str) else v for k, v in changes.items()}}
    result = snapshot(row, updated, images)
    if result != snapshot(row, details, images):
        store = ensure_locked(db, GAME_KNOWLEDGE_CODE, "游戏知识属性", actor)
        store.options = [item for item in store.options or [] if item["id"] != row.id] + [dict(updated, id=row.id)]
        store.updated_by = actor
        db.flush()
    record_audit(db, actor=actor, action="GAME_CATALOG_SAVE", entity_type="GameCatalogEntry",
                 entity_id=row.id, before=before, after=result)
    return result
