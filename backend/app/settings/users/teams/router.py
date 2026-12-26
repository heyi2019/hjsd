from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser
from app.domain.users import Team
from app.shared.team_scope import current_team
from app.settings.auth.team_grants import module_catalog
from app.settings.auth.session import get_current_user
from app.settings.users.teams import writes as team_writes
from app.settings.users.teams.schemas import TeamCreate, TeamOut, TeamUpdate, TeamProfile

router = APIRouter(prefix="/teams", tags=["teams"])


def _output(item: Team, actor: CurrentUser, counts: dict[int, int]) -> dict:
    result = TeamOut.model_validate(item, from_attributes=True)
    result.member_count = counts.get(item.id, 0)
    result.revision = result.profile_revision()
    data = result.model_dump()
    if not actor.is_admin:
        data.update(enabled_modules=None, contact_name=None, contact_phone=None, member_count=0)
    return data


@router.get("/modules")
def team_modules(actor: CurrentUser = Depends(get_current_user)) -> list[dict]:
    if not actor.is_admin:
        raise PermissionDenied("只有平台管理员可配置团队功能")
    return module_catalog()


@router.get("", response_model=list[TeamOut])
def list_teams(actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    counts = team_writes.member_counts(db) if actor.is_admin else {}
    return [_output(item, actor, counts) for item in db.scalars(select(Team).order_by(Team.id))]


@router.post("", response_model=TeamOut, status_code=201)
def create_team(payload: TeamCreate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> TeamOut:
    if not actor.has("team.create") or (current_team(db) and not actor.is_admin):
        raise PermissionDenied("无权新增团队")
    if not actor.is_admin and payload.model_fields_set.intersection(TeamProfile.model_fields):
        raise PermissionDenied("只有管理员可配置团队授权资料")
    item = team_writes.create_team(
        db,
        profile=payload.model_dump(include=set(TeamProfile.model_fields)),
        name=payload.name,
        description=payload.description,
        actor=actor.username,
    )
    return _output(item, actor, team_writes.member_counts(db))


@router.patch("/{team_id}", response_model=TeamOut)
def update_team(team_id: int, payload: TeamUpdate, actor: CurrentUser = Depends(get_current_user), db: Session = Depends(get_db)) -> TeamOut:
    if not actor.is_admin and (not actor.has("team.status") or payload.model_fields_set - {"expected_revision"} != {"is_active"}
                               or team_id in actor.team_ids):
        raise PermissionDenied("只能启停本人未加入的团队")
    if "enabled_modules" in payload.model_fields_set and not payload.expected_revision:
        raise Validation("请先刷新团队资料再保存授权")
    item = team_writes.update_team(
        db,
        team_id,
        changes=payload.model_dump(exclude_unset=True, exclude={"expected_revision"}),
        expected_revision=payload.expected_revision,
        actor=actor.username,
    )
    return _output(item, actor, team_writes.member_counts(db))
