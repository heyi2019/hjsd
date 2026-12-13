"""按游戏与英雄名称导入资料，不依赖来源库的编号。"""
from pydantic import Field
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.schemas import RequestModel
from .game_catalog import CatalogDraft, Kind, list_entries, save_entry
from .game_types import _get_game_type_or_404, _lock_game_types


class EntryImport(RequestModel):
    game: str
    kind: Kind
    name: str = Field(min_length=1, max_length=100)
    hero: str | None = None
    aliases: list[str] = Field(default_factory=list, max_length=100)
    rarity: str = Field(default="", max_length=50)
    value_grade: str = Field(default="", max_length=30)
    is_active: bool = Field(default=True, strict=True)


class CatalogImport(RequestModel):
    items: list[EntryImport] = Field(min_length=1, max_length=10000)


def import_entries(db: Session, game_id: int, payload: CatalogImport, actor: str) -> dict:
    with db.begin_nested():
        _lock_game_types(db)
        game = _get_game_type_or_404(db, game_id)
        rows = list_entries(db, game_id)
        heroes = {r["name"]: r["id"] for r in rows if r["kind"] == "hero"}
        seen = {(r["kind"], r["hero_id"], r["name"].casefold()) for r in rows}
        created = 0
        for number, item in sorted(enumerate(payload.items, 1), key=lambda pair: pair[1].kind == "skin"):
            if item.game != game.name:
                raise Validation(f"第 {number} 条资料与当前游戏不符")
            owner = heroes.get(item.hero) if item.hero else None
            if (item.kind == "skin" and not owner) or (item.kind != "skin" and item.hero is not None):
                raise Validation(f"第 {number} 条资料的所属英雄无效")
            name = item.name.strip()
            if not name or any("\x00" in s for s in (name, *item.aliases, item.rarity, item.value_grade)):
                raise Validation(f"第 {number} 条资料包含空名称或非法字符")
            key = item.kind, owner, name.casefold()
            if key in seen:
                continue
            draft = CatalogDraft(**item.model_dump(exclude={"game", "hero"}), hero_id=owner)
            result = save_entry(db, game_id, draft, actor)
            if item.kind == "hero":
                heroes[name] = result["id"]
            seen.add(key)
            created += 1
        return {"created": created, "skipped": len(payload.items) - created}
