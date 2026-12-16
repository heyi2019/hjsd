"""员工确认的游戏知识直接入库。仅补充别名或新增资料，不接受覆盖已有属性的请求。"""
from collections import defaultdict
from typing import Annotated, Literal, Self
import unicodedata

from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy.orm import Session

from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.schemas import DatabaseId, RequestModel
from app.core.security import CurrentUser, PERM_ORDER_TYPE_MANAGE
from app.settings.ai_training.access import can_contribute
from app.shared.ai.ai_training import Feature
from app.shared.audit import record_audit
from app.shared.games.game_knowledge import active_entries
from app.shared.idempotency import complete_idempotency, reserve_idempotency
from .game_catalog import CatalogDraft, Kind, list_entries, save_entry
from .game_types import _get_game_type_or_404, _lock_game_types

Word = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Source = Feature | Literal["manual", "ai"]


class LearnEntry(RequestModel):
    kind: Kind
    name: Word
    aliases: list[Word] = Field(default_factory=list, max_length=100)
    hero_id: DatabaseId | None = None

    @model_validator(mode="after")
    def valid_entry(self) -> Self:
        if (self.kind == "skin") != (self.hero_id is not None):
            raise ValueError("仅皮肤需要指定所属英雄")
        if any(not text.isprintable() for text in (self.name, *self.aliases)):
            raise ValueError("名称和别名不能包含控制字符")
        return self


class LearnRequest(RequestModel):
    request_id: str = Field(min_length=1, max_length=80, pattern=r"^[!-~]+$")
    source: Source
    entries: list[LearnEntry] = Field(min_length=1, max_length=100)


class LearnResult(BaseModel):
    created: int = 0
    updated: int = 0
    unchanged: int = 0


def _enabled(db: Session, game_id: int) -> None:
    if not _get_game_type_or_404(db, game_id).is_active:
        raise Validation("请选择已启用的游戏")


def heroes(db: Session, game_id: int) -> list[dict]:
    _enabled(db, game_id)
    return [{"id": row.id, "name": row.name} for row in active_entries(db, game_id, include_assets=False)
            if row.kind == "hero"]


def _key(word: str) -> str:
    return unicodedata.normalize("NFKC", word).casefold()


def _plan(rows: list[dict], entries: list[LearnEntry]) -> tuple[list[CatalogDraft], int]:
    """全批校验通过才写入。不同英雄可拥有同名皮肤，新增别名不得抢占其他记录的词义。"""
    owners = {row["id"] for row in rows if row["kind"] == "hero" and row["is_active"]}
    records = defaultdict(list)
    meanings = defaultdict(set)
    for row in rows:
        key = row["kind"], row["hero_id"], _key(row["name"])
        records[key].append(row)
        for word in (row["name"], *row["aliases"]):
            meanings[_key(word)].add(key)

    # 同一次确认里对同一条资料的多项补充只生成一个版本。
    planned = {}
    for entry in entries:
        if entry.hero_id is not None and entry.hero_id not in owners:
            raise Validation(f"请为「{entry.name}」选择本游戏已启用的英雄")
        key = entry.kind, entry.hero_id, _key(entry.name)
        matches = records[key]
        if len(matches) > 1:
            raise Conflict(f"「{entry.name}」有多个同名资料，请先核对")
        existing = matches[0] if matches else None
        if existing and not existing["is_active"]:
            raise Validation(f"「{entry.name}」已停用，不能自动恢复")
        if key not in planned:
            if not existing:
                # 允许分属不同英雄的同名皮肤，不放宽对别名冲突的检查。
                if any(not (entry.kind == kind == "skin" and key[2] == name)
                       for kind, _, name in meanings[key[2]]):
                    raise Conflict(f"「{entry.name}」与其他资料的名称或别名冲突")
                meanings[key[2]].add(key)
            planned[key] = {
                "id": existing["id"] if existing else None,
                "revision": existing["revision"] if existing else 0,
                "name": existing["name"] if existing else entry.name,
                "aliases": list(existing["aliases"]) if existing else [],
                "kind": entry.kind, "hero_id": entry.hero_id,
            }
        target = planned[key]["aliases"]
        seen = {key[2], *(_key(word) for word in target)}
        for alias in entry.aliases:
            normalized = _key(alias)
            if normalized in seen:
                continue
            if meanings[normalized] - {key}:
                raise Conflict(f"别名「{alias}」与其他资料的名称或别名冲突")
            if len(target) >= 100:
                raise Validation(f"「{entry.name}」合并后的别名超过 100 个")
            target.append(alias)
            seen.add(normalized)
            meanings[normalized].add(key)

    drafts = [CatalogDraft(**draft) for key, draft in planned.items()
              if not records[key] or draft["aliases"] != records[key][0]["aliases"]]
    return drafts, len(planned) - len(drafts)


def learn(db: Session, game_id: int, payload: LearnRequest, user: CurrentUser) -> LearnResult:
    if not user.has(PERM_ORDER_TYPE_MANAGE):
        if payload.source in ("manual", "ai") or not can_contribute(payload.source, user):
            raise PermissionDenied("缺少该业务的资料学习权限")

    with db.begin_nested():
        record, replay = reserve_idempotency(
            db, user_id=user.id, scope=f"catalog-learn.{game_id}", key=payload.request_id, payload=payload,
        )
        if replay is not None:
            return LearnResult.model_validate(replay)
        _lock_game_types(db)
        _enabled(db, game_id)
        drafts, unchanged = _plan(list_entries(db, game_id), payload.entries)
        result = LearnResult(unchanged=unchanged)
        ids = []
        for draft in drafts:
            saved = save_entry(db, game_id, draft, user.username)
            ids.append(saved["id"])
            if draft.id is None:
                result.created += 1
            else:
                result.updated += 1
        record_audit(db, actor=user.username, action="GAME_CATALOG_LEARN", entity_type="GameCatalogEntry",
                     entity_id=f"learn-{record.id}", after={"game_id": game_id, "source": payload.source,
                                                          "entries": ids, **result.model_dump()})
        complete_idempotency(record, result)
        db.flush()
        return result
