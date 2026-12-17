"""游戏知识读取。游戏和英雄的停用传递到子项，参考图只返回私有附件编号。"""
from collections import defaultdict
from dataclasses import dataclass

from sqlalchemy import String, cast, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.orm import Session

from app.domain.artwork import ArtworkValue
from app.domain.attachments import Attachment
from app.domain.foundation import GameCatalogEntry as Entry, GameTypeOption
from app.domain.options import OptionSet
from app.shared.options.fixed_option_codes import GAME_KNOWLEDGE_CODE
from app.shared.games.game_catalog_names import catalog_name_key

CATALOG_IMAGE = "game_catalog"


@dataclass(frozen=True)
class KnowledgeEntry:
    id: int
    game_id: int
    game: str
    kind: str
    name: str
    hero_id: int | None
    aliases: list[str]
    is_active: bool
    quality: str
    rarity: str
    value_grade: str
    priority: int
    reference_images: list[int]


def attributes(db: Session) -> dict[int, dict]:
    rows = db.scalar(select(OptionSet.options).where(OptionSet.code == GAME_KNOWLEDGE_CODE))
    return {entry["id"]: entry for entry in rows or []}


def industry_terms(details: dict[int, dict], game_id: int | None) -> list[dict]:
    return [item for item in details.values() if item.get("kind") == "term"
            and (game_id is None or item["game_id"] == game_id)]


def image_ids(db: Session, game_id: int | None, entry_ids: list[int] | None = None) -> dict[int, list[int]]:
    stmt = (
        select(Entry.id, Attachment.id)
        .join(Attachment, Attachment.entity_id == cast(Entry.id, String))
        .where(Attachment.entity_type == CATALOG_IMAGE, Attachment.deleted_at.is_(None))
        .order_by(Attachment.id)
    )
    if game_id is not None:
        stmt = stmt.where(Entry.game_id == game_id)
    if entry_ids is not None:
        stmt = stmt.where(Entry.id.in_(entry_ids))
    result = defaultdict(list)
    for entry_id, attachment_id in db.execute(stmt):
        result[entry_id].append(attachment_id)
    return result


def latest_skin_values(db: Session, game_id: int | None) -> list[ArtworkValue]:
    """按游戏、原始皮肤全名取最新版本，保留历史价值库中尚未录入游戏资料的记录。"""
    stmt = select(ArtworkValue).ext(distinct_on(ArtworkValue.game_id, ArtworkValue.name)).order_by(
        ArtworkValue.game_id, ArtworkValue.name, ArtworkValue.revision.desc()
    )
    if game_id is not None:
        stmt = stmt.where(ArtworkValue.game_id == game_id)
    return list(db.scalars(stmt))


def _skin_values(db: Session, game_id: int | None) -> dict[tuple[int, str], ArtworkValue]:
    # 全名只有分隔符差异且存在多条时，交由人工核对。
    values = defaultdict(list)
    for row in latest_skin_values(db, game_id):
        values[row.game_id, catalog_name_key(row.name)].append(row)
    return {key: items[0] for key, items in values.items() if len(items) == 1}


def active_entries(db: Session, game_id: int | None = None, *, include_disabled: bool = False,
                   include_assets: bool = True) -> list[KnowledgeEntry]:
    stmt = select(Entry, GameTypeOption.name, GameTypeOption.is_active).join(
        GameTypeOption, GameTypeOption.id == Entry.game_id
    ).order_by(Entry.id)
    if game_id is not None:
        stmt = stmt.where(Entry.game_id == game_id)
    if not include_disabled:
        stmt = stmt.where(GameTypeOption.is_active.is_(True))
    rows = db.execute(stmt).all()
    details = attributes(db)
    heroes = {row.id: row for row, _, _ in rows if row.kind == "hero"}
    images = image_ids(db, game_id) if include_assets and rows else {}
    values = _skin_values(db, game_id) if include_assets and any(row.kind == "skin" for row, _, _ in rows) else {}
    result = []
    for row, game, enabled in rows:
        attrs = details.get(row.id, {})
        active = enabled and attrs.get("is_active", True)
        value = None
        if row.kind == "skin":
            owner = heroes.get(row.hero_id)
            if owner is None or owner.game_id != row.game_id:
                continue
            active = active and details.get(owner.id, {}).get("is_active", True)
            value = values.get((row.game_id, catalog_name_key(f"{owner.name}·{row.name}")))
        if active or include_disabled:
            result.append(KnowledgeEntry(
                id=row.id, game_id=row.game_id, game=game, kind=row.kind, name=row.name, hero_id=row.hero_id,
                aliases=row.aliases, is_active=active, quality=value.quality if value else "",
                rarity=attrs.get("rarity", ""), value_grade=attrs.get("value_grade", ""),
                priority=value.priority if value else 0, reference_images=images.get(row.id, []),
            ))
    terms = industry_terms(details, game_id)
    if terms:
        # 游戏即使尚未录入任何英雄、道具，也可以独立维护行业术语。
        games = {game.id: game for game in db.scalars(select(GameTypeOption).where(
            GameTypeOption.id.in_({item["game_id"] for item in terms})
        ).execution_options(populate_existing=True))}
        for term in terms:
            owner = games.get(term["game_id"])
            if not owner:
                continue
            active = owner.is_active and term["is_active"]
            if active or include_disabled:
                result.append(KnowledgeEntry(
                    id=term["id"], game_id=owner.id, game=owner.name, kind="term", name=term["name"], hero_id=None,
                    aliases=term["aliases"], is_active=active, quality="", rarity="", value_grade="",
                    priority=0, reference_images=[],
                ))
    return result


def active_skin_values(db: Session, game_id: int | None) -> list[ArtworkValue]:
    """仅用于生成任务。停用的皮肤及其简称不再通过历史价值记录参与展示排序。"""
    if game_id is None or not db.scalar(select(GameTypeOption.is_active).where(GameTypeOption.id == game_id)):
        return []
    values = _skin_values(db, game_id)
    if not values:
        return []
    entries = active_entries(db, game_id, include_disabled=True, include_assets=False)
    heroes = {r.id: r for r in entries if r.kind == "hero"}
    for skin in entries:
        if skin.kind != "skin" or skin.is_active:
            continue
        owner = heroes[skin.hero_id]
        for alias in (skin.name, *skin.aliases):
            for prefix in ("", owner.name, *owner.aliases):
                values.pop((game_id, catalog_name_key(prefix + alias)), None)
    return list(values.values())
