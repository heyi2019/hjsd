"""将启用游戏的资料投影为找号检索词，不写回旧简称表。"""
from collections import defaultdict

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.foundation import GameCatalogEntry as Entry, GameTypeOption


def merge_catalog(db: Session, legacy: list[dict]) -> list[dict]:
    rows = db.execute(
        select(GameTypeOption.name.label("game"), Entry.id, Entry.kind, Entry.name, Entry.hero_id, Entry.aliases)
        .join(Entry, Entry.game_id == GameTypeOption.id)
        .where(GameTypeOption.is_active.is_(True)).order_by(Entry.id)
    ).all()
    if not rows:
        return legacy
    heroes = {(r.game, r.id): r.name for r in rows if r.kind == "hero"}
    owners = defaultdict(set)
    for row in rows:
        if row.kind == "skin":
            owners[row.game, row.name].add(row.hero_id)

    # 同名皮肤保留英雄限定，避免将“吕布末日机甲”扩展为其他英雄的皮肤。
    managed = set()
    candidates = []
    meanings = defaultdict(set)
    for row in rows:
        hero = heroes.get((row.game, row.hero_id), "")
        if row.kind == "skin" and not hero:
            continue
        key = (row.game, row.kind, hero, row.name)
        managed.add(key)
        name = hero + row.name if hero and len(owners[row.game, row.name]) > 1 else row.name
        aliases = [name, *row.aliases]
        if name != row.name:
            # 选号站标题同时使用“英雄-皮肤”“英雄 皮肤”和直接拼接。
            aliases.extend(hero + sep + row.name for sep in ("-", " ", "·"))
        for alias in dict.fromkeys(aliases):
            meanings[row.game, alias.casefold()].add(key)
            candidates.append(dict(game=row.game, type=row.kind, hero=hero, alias=alias, canonical=name))

    # 资料库已接管的记录以当前简称为准，通用词和未迁入的历史词继续生效。
    result = []
    for item in legacy:
        game = item.get("game", "")
        key = (game, item.get("type"), item.get("hero", ""), item.get("canonical"))
        if key in managed or (game, item["alias"].casefold()) in meanings:
            continue
        result.append(item)
    for item in candidates:
        if len(meanings[item["game"], item["alias"].casefold()]) == 1:
            result.append(item)
    return result
