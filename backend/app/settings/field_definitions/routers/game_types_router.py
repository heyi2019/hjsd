"""游戏类型主数据端点（BAS-02/03，从原 router.py 逐字拆出）。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser, PERM_ORDER_TYPE_MANAGE
from app.settings.auth.session import get_current_user
from app.core.actor import actor_name as _actor
from app.settings.field_definitions import schemas
from app.settings.field_definitions.games import catalog_import, game_catalog
from app.settings.field_definitions.games.game_types import (
    create_game_type as foundation_create_game_type,
    delete_game_type as foundation_delete_game_type,
    list_game_types as foundation_list_game_types,
    reorder_game_types as foundation_reorder_game_types,
    set_game_type_active as foundation_set_game_type_active,
    set_game_type_default as foundation_set_game_type_default,
    update_game_type as foundation_update_game_type,
)
from app.domain.foundation import GameTypeOption
from ..games.game_icons import icons
from ._router_shared import manage_game_types

router = APIRouter(tags=["BAS-02/03 业务与资金主数据"])


def _with_icons(db: Session, items: list[GameTypeOption]) -> list[schemas.GameTypeOut]:
    images = icons(db)
    return [
        schemas.GameTypeOut.model_validate(item).model_copy(update={"icon": images.get(item.id)})
        for item in items
    ]


@router.get("/game-types", response_model=list[schemas.GameTypeOut])
def list_game_types(
    include_inactive: bool = Query(default=True),
    include_catalog_total: bool = False,
    db: Session = Depends(get_db),
    _user: CurrentUser = Depends(get_current_user),
) -> list[schemas.GameTypeOut]:
    games = _with_icons(db, foundation_list_game_types(db, include_inactive=include_inactive))
    if include_catalog_total and _user.has(PERM_ORDER_TYPE_MANAGE):
        totals = game_catalog.catalog_totals(db)
        for game in games:
            game.catalog_total = totals.get(game.id, 0)
    return games


@router.put("/game-types/order", response_model=list[schemas.GameTypeOut])
def reorder_game_types(
    payload: schemas.PoolOrderUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_game_types,
) -> list[schemas.GameTypeOut]:
    return _with_icons(db, foundation_reorder_game_types(
        db, payload.ids, payload.expected_ids, actor=_actor(user)))


@router.post("/game-types", response_model=schemas.GameTypeOut, status_code=201)
def create_game_type(
    payload: schemas.GameTypeCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_game_types,
) -> schemas.GameTypeOut:
    item = foundation_create_game_type(
        db,
        name=payload.name,
        icon_change=payload.icon_change.model_dump() if payload.icon_change else None,
        sort_order=payload.sort_order,
        is_default=payload.is_default,
        channel_regions=[item.model_dump(exclude_none=True) for item in payload.channel_regions],
        actor=_actor(user),
    )
    return _with_icons(db, [item])[0]


@router.patch("/game-types/{game_type_id}", response_model=schemas.GameTypeOut)
def update_game_type(
    game_type_id: int,
    payload: schemas.GameTypeUpdate,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_game_types,
) -> schemas.GameTypeOut:
    item = foundation_update_game_type(db, game_type_id, actor=_actor(user), **payload.model_dump(exclude_unset=True))
    return _with_icons(db, [item])[0]


@router.patch("/game-types/{game_type_id}/active", response_model=schemas.GameTypeOut)
def set_game_type_active(
    game_type_id: int,
    active: bool = Query(...),
    db: Session = Depends(get_db),
    user: CurrentUser = manage_game_types,
) -> schemas.GameTypeOut:
    item = foundation_set_game_type_active(db, game_type_id, active, actor=_actor(user))
    return _with_icons(db, [item])[0]


@router.patch("/game-types/{game_type_id}/default", response_model=schemas.GameTypeOut)
def set_game_type_default(
    game_type_id: int,
    is_default: bool = Query(...),
    db: Session = Depends(get_db),
    user: CurrentUser = manage_game_types,
) -> schemas.GameTypeOut:
    item = foundation_set_game_type_default(db, game_type_id, is_default, actor=_actor(user))
    return _with_icons(db, [item])[0]


@router.delete("/game-types/{game_type_id}", status_code=204)
def delete_game_type(
    game_type_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = manage_game_types,
) -> Response:
    foundation_delete_game_type(db, game_type_id, actor=_actor(user))
    db.flush()
    return Response(status_code=204)


@router.get("/game-types/{game_type_id}/catalog", response_model=list[game_catalog.CatalogEntryOut] | game_catalog.CatalogPageOut)
def game_catalog_list(
    game_type_id: int, kind: game_catalog.Kind | None = None, limit: int = Query(default=12, ge=1, le=100),
    offset: int = Query(default=0, ge=0), keyword: str = Query(default="", max_length=200),
    active: bool | None = None,
    db: Session = Depends(get_db), _user: CurrentUser = manage_game_types,
):
    if kind is not None:
        return game_catalog.catalog_page(db, game_type_id, kind, limit, offset, keyword, active)
    return game_catalog.list_entries(db, game_type_id)


@router.post("/game-types/{game_type_id}/catalog", response_model=game_catalog.CatalogEntryOut)
def game_catalog_save(
    game_type_id: int, payload: game_catalog.CatalogDraft,
    db: Session = Depends(get_db), user: CurrentUser = manage_game_types,
):
    return game_catalog.save_entry(db, game_type_id, payload, _actor(user))


@router.post("/game-types/{game_type_id}/catalog/import")
def import_catalog(game_type_id: int, payload: catalog_import.CatalogImport,
                   db: Session = Depends(get_db), user: CurrentUser = manage_game_types) -> dict[str, int]:
    return catalog_import.import_entries(db, game_type_id, payload, _actor(user))
