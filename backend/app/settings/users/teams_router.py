from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import CurrentUser
from app.domain.users import Team
from app.settings.auth.session import get_current_user
from app.settings.users import teams as team_writes
from app.core.errors import PermissionDenied
from app.settings.users.schemas import TeamCreate, TeamOut, TeamUpdate

router = APIRouter(prefix="/teams", tags=["teams"])


@router.get("", response_model=list[TeamOut])
def list_teams(_user: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[TeamOut]:
    return [
        {"id": item.id, "code": item.code, "name": item.name, "description": item.description, "is_active": item.is_active}
        for item in db.scalars(select(Team).order_by(Team.id)).all()
    ]


@router.post("", response_model=TeamOut, status_code=201)
def create_team(payload: TeamCreate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> TeamOut:
    if not actor.has("team.create"):
        raise PermissionDenied("无权新增团队")
    item = team_writes.create_team(
        db,
        name=payload.name,
        description=payload.description,
        actor=actor.username,
    )
    return {"id": item.id, "code": item.code, "name": item.name, "description": item.description, "is_active": item.is_active}


@router.patch("/{team_id}", response_model=TeamOut)
def update_team(team_id: int, payload: TeamUpdate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> TeamOut:
    if not actor.is_admin and (not actor.has("team.status") or payload.model_fields_set - {"expected_revision"} != {"is_active"}
                               or team_id in actor.team_ids):
        raise PermissionDenied("只能启停本人未加入的团队")
    item = team_writes.update_team(
        db,
        team_id,
        changes=payload.model_dump(exclude_unset=True, exclude={"expected_revision"}),
        expected_revision=payload.expected_revision,
        actor=actor.username,
    )
    return {"id": item.id, "code": item.code, "name": item.name, "description": item.description, "is_active": item.is_active}
