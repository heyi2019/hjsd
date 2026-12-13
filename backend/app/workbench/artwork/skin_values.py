"""按王者荣耀皮肤全名保留展示优先级修订，不参与资产估价。"""
from typing import Annotated

from fastapi import APIRouter, Depends
from pydantic import Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import Conflict, Validation
from app.core.schemas import RequestModel
from app.core.security import CurrentUser, PERM_ARTWORK_USE, PERM_ARTWORK_VALUE_MANAGE
from app.domain.artwork import ArtworkValue
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.workbench.artwork.jobs import game_id

router = APIRouter(prefix="/artwork/skin-values", tags=["AI作图皮肤价值"])
DB = Annotated[Session, Depends(get_db)]


class Skin(RequestModel):
    name: str = Field(min_length=1, max_length=100)
    quality: str = Field(min_length=1, max_length=50)
    priority: int = Field(ge=0, le=999)
    source: str = Field(min_length=1, max_length=200)
    expected_revision: int = Field(ge=0)


def describe(row):
    return {key: getattr(row, key) for key in ("name", "quality", "priority", "source", "revision")}


@router.get("", response_model=list[dict[str, object]])
def values(db: DB, user: CurrentUser = require_permissions(PERM_ARTWORK_USE)):
    rows = db.scalars(select(ArtworkValue).where(ArtworkValue.game_id == game_id(db))
                      .distinct(ArtworkValue.name).order_by(ArtworkValue.name, ArtworkValue.revision.desc()))
    return [describe(row) for row in rows]


@router.put("", response_model=dict[str, object])
def save(payload: Skin, db: DB, user: CurrentUser = require_permissions(PERM_ARTWORK_USE, PERM_ARTWORK_VALUE_MANAGE)):
    game = game_id(db)
    if not game:
        raise Validation("请先在游戏类型中启用王者荣耀")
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
