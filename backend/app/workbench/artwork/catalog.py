"""按任务所属游戏构建名称索引。仅用于归一和分组，不提供拥有、品质或价格依据。"""
from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.foundation import GameCatalogEntry, GameTypeOption
from .listing_text import catalog_key


def catalog_index(db: Session, game_id: int | None) -> tuple[dict[str, str], dict[str, str]]:
    if game_id is None:
        return {}, {}
    entries = list(db.scalars(
        select(GameCatalogEntry).join(GameTypeOption, GameTypeOption.id == GameCatalogEntry.game_id)
        .where(GameCatalogEntry.game_id == game_id, GameTypeOption.is_active.is_(True))
    ))
    heroes = {row.id: row for row in entries if row.kind == "hero"}
    matches = defaultdict(set)
    for row in entries:
        names = {row.name, *row.aliases}
        if row.kind == "skin":
            hero = heroes.get(row.hero_id)
            if not hero:
                continue
            canonical = f"{hero.name}·{row.name}"
            names |= {prefix + name for prefix in (hero.name, *hero.aliases) for name in names
                      if not name.startswith(prefix)}
        else:
            canonical = row.name
        for name in names:
            key = catalog_key(name)
            if key:
                matches[key].add((row.kind, canonical))

    skins, groups = {}, {}
    for key, choices in matches.items():
        if len(choices) != 1:
            continue
        kind, name = next(iter(choices))
        if kind == "skin":
            skins[key] = name
        groups[key] = "英雄" if kind == "hero" else "配置"
    return skins, groups
