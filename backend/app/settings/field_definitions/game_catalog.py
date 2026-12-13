"""游戏资料维护，按游戏隔离，允许不同英雄拥有同名皮肤。"""
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, Validation
from app.core.schemas import RequestModel
from app.domain.foundation import GameCatalogEntry as Entry
from app.shared.audit import record_audit
from .game_types import _get_game_type_or_404, _lock_game_types


class CatalogDraft(RequestModel):
    id: int | None = Field(default=None, gt=0)
    revision: int = Field(default=0, ge=0)
    kind: Literal["hero", "skin", "item"]
    name: str = Field(min_length=1, max_length=100)
    hero_id: int | None = Field(default=None, gt=0)
    aliases: list[str] = Field(default_factory=list, max_length=100)


class CatalogEntryOut(BaseModel):
    id: int
    game_id: int
    kind: Literal["hero", "skin", "item"]
    name: str
    hero_id: int | None
    aliases: list[str]
    revision: int


def snapshot(row: Entry) -> dict:
    return {key: getattr(row, key) for key in ("id", "game_id", "kind", "name", "hero_id", "aliases", "revision")}


def list_entries(db: Session, game_id: int) -> list[dict]:
    _get_game_type_or_404(db, game_id)
    return [snapshot(row) for row in db.scalars(select(Entry).where(Entry.game_id == game_id).order_by(Entry.id))]


def save_entry(db: Session, game_id: int, draft: CatalogDraft, actor: str) -> dict:
    _lock_game_types(db)
    _get_game_type_or_404(db, game_id)
    name = draft.name.strip()
    aliases = list(dict.fromkeys(a.strip() for a in draft.aliases if a.strip() and a.strip() != name))
    if not name or any(len(a) > 100 for a in aliases):
        raise Validation("请填写名称，简称不得超过100字")
    if (draft.kind == "skin") != (draft.hero_id is not None):
        raise Validation("仅皮肤需要指定所属英雄")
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
    before = snapshot(row) if row else None
    if not row:
        row = Entry(game_id=game_id, kind=draft.kind, created_by=actor)
        db.add(row)
    row.name, row.hero_id, row.aliases = name, draft.hero_id, aliases
    row.updated_by, row.revision = actor, draft.revision + 1
    db.flush()
    result = snapshot(row)
    record_audit(db, actor=actor, action="GAME_CATALOG_SAVE", entity_type="GameCatalogEntry",
                 entity_id=row.id, before=before, after=result)
    return result
