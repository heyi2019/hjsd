"""按任务所属游戏构建名称索引。仅用于归一和分组，不提供拥有、品质或价格依据。"""
from collections import defaultdict

from sqlalchemy.orm import Session

from app.shared.games.game_catalog_names import catalog_name_key
from app.shared.games.game_terms import catalog_terms


def catalog_index(db: Session, game_id: int | None) -> tuple[dict[str, str], dict[str, str]]:
    if game_id is None:
        return {}, {}
    entries = catalog_terms(db, game_id)
    heroes = defaultdict(set)
    for row in entries:
        if row.get("type") == "hero":
            heroes[row["canonical"]].add(row["alias"])
    matches = defaultdict(set)
    for row in entries:
        kind = row.get("type")
        if kind not in ("hero", "item", "skin"):
            continue
        canonical = row["canonical"]
        names = {canonical, row["alias"]}
        if kind == "skin":
            hero = row.get("hero")
            if not hero:
                continue
            # 原名本身可能以英雄名开头，不能从带归属的搜索词反向截取。
            bare = row["name"]
            canonical = f"{hero}·{bare}"
            names |= {prefix + name for prefix in (hero, *heroes[hero]) for name in (bare, row["alias"])
                      if not name.startswith(prefix)}
        for name in names:
            key = catalog_name_key(name)
            if key:
                matches[key].add((kind, canonical))

    skins, groups = {}, {}
    for key, choices in matches.items():
        if len(choices) != 1:
            continue
        kind, name = next(iter(choices))
        if kind == "skin":
            skins[key] = name
        groups[key] = "英雄" if kind == "hero" else "配置"
    return skins, groups
