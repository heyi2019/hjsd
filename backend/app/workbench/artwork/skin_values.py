"""按游戏和皮肤全名保留品质及展示优先级修订，原作图入口默认王者荣耀。"""
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, Validation
from app.core.schemas import DatabaseId, RequestModel
from app.core.security import CurrentUser, PERM_ARTWORK_USE, PERM_ARTWORK_VALUE_MANAGE
from app.domain.artwork import ArtworkValue
from app.domain.foundation import GameTypeOption
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.games.game_knowledge import latest_skin_values
from app.workbench.artwork.execution.jobs import game_id as default_game

router = APIRouter(prefix="/artwork/skin-values", tags=["AI作图皮肤价值"])
DB = Annotated[Session, Depends(get_db)]


class Skin(RequestModel):
    game_id: DatabaseId | None = None
    name: str = Field(min_length=1, max_length=201)
    quality: str = Field(min_length=1, max_length=50)
    priority: int = Field(ge=0, le=999)
    source: str = Field(min_length=1, max_length=200)
    expected_revision: int = Field(ge=0)


def describe(row):
    return {key: getattr(row, key) for key in ("name", "quality", "priority", "source", "revision")}


@router.get("", response_model=list[dict[str, object]])
def values(db: DB, user: CurrentUser = require_permissions(PERM_ARTWORK_USE), game_id: int | None = None):
    game = game_id if game_id is not None else default_game(db)
    return [describe(row) for row in latest_skin_values(db, game)] if game else []


@router.put("", response_model=dict[str, object])
def save(payload: Skin, db: DB, user: CurrentUser = require_permissions(PERM_ARTWORK_USE, PERM_ARTWORK_VALUE_MANAGE)):
    game = payload.game_id or default_game(db)
    if not game:
        raise Validation("请先在游戏类型中启用王者荣耀")
    if not db.scalar(select(GameTypeOption.is_active).where(GameTypeOption.id == game).with_for_update()):
        raise Validation("请选择已启用的游戏")
    name = payload.name.strip()
    if not name or not payload.source.strip() or not payload.quality.strip():
        raise Validation("请填写皮肤全名、品质及依据")
    db.execute(select(func.pg_advisory_xact_lock(15004062)))
    previous = db.scalar(select(ArtworkValue).where(ArtworkValue.game_id == game, ArtworkValue.name == name)
                         .order_by(ArtworkValue.revision.desc()).limit(1))
    if (previous.revision if previous else 0) != payload.expected_revision:
        raise Conflict("皮肤资料已更新，请刷新")
    row = ArtworkValue(game_id=game, name=name, priority=payload.priority, quality=payload.quality.strip(),
                       source=payload.source.strip(), revision=payload.expected_revision + 1,
                       created_by=user.username, updated_by=user.username)
    db.add(row)
    db.flush()
    record_audit(db, action="ARTWORK_VALUE", actor=user.username, entity_type="artwork_skin_value",
                 entity_id=row.id, before=describe(previous) if previous else None, after=describe(row))
    return describe(row)
