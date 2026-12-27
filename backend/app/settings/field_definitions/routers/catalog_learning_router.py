"""游戏知识学习。业务人员仅获取选择归属所需的英雄名称与编号。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Path
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.schemas import MAX_DATABASE_ID
from app.core.security import CurrentUser, PERM_ORDER_TYPE_MANAGE
from app.settings.ai_training.access import can_contribute
from app.settings.auth.session import get_current_user
from app.settings.field_definitions.games import catalog_learning
from app.shared.options.fixed_option_codes import AI_TRAINING_CODES

router = APIRouter(prefix="/game-types/{game_id}/catalog", tags=["游戏知识学习"])
DB = Annotated[Session, Depends(get_db)]
User = Annotated[CurrentUser, Depends(get_current_user)]
Game = Annotated[int, Path(gt=0, le=MAX_DATABASE_ID)]


class HeroOption(BaseModel):
    id: int
    name: str


@router.get("/heroes", response_model=list[HeroOption])
def heroes(game_id: Game, db: DB, user: User):
    if not user.has(PERM_ORDER_TYPE_MANAGE) and not any(can_contribute(feature, user) for feature in AI_TRAINING_CODES):
        raise PermissionDenied("缺少资料学习权限")
    return catalog_learning.heroes(db, game_id)


@router.post("/learn")
def learn(game_id: Game, payload: catalog_learning.LearnRequest, db: DB, user: User) -> catalog_learning.LearnResult:
    return catalog_learning.learn(db, game_id, payload, user)
