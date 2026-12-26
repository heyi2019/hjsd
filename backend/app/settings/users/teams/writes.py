"""settings.users.teams：团队的写入。"""
from __future__ import annotations

from collections.abc import Mapping

from sqlalchemy import cast, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.shared.team_scope import bind_team
from app.settings.field_definitions.seeds import seed_foundation
from app.settings.field_definitions.catalog_seed import seed_catalog
from app.core.write_revision import check_revision
from app.settings.users.teams.schemas import TeamOut
from app.settings.users.lead_access import release_inaccessible_followups
from app.core.errors import Validation
from app.domain.enums import AuditAction
from app.domain.users import Team, User
from app.shared.options.option_codes import allocate_option_code
from app.settings.auth.account_validation import required_text
from app.settings.users._validation import (
    _TEAM_MUTABLE_FIELDS,
    _required_bool,
    _team_snapshot,
)


def member_counts(session: Session) -> dict[int, int]:
    counts: dict[int, int] = {}
    for ids in session.scalars(select(User.team_ids).where(User.is_active.is_(True))):
        for key in set(ids or []):
            counts[key] = counts.get(key, 0) + 1
    return counts


def check_capacity(session: Session, ids: list[int]) -> None:
    if not ids:
        return
    teams = session.scalars(select(Team).where(Team.id.in_(ids)).order_by(Team.id)
                            .with_for_update().execution_options(populate_existing=True)).all()
    counts = member_counts(session)
    for team in teams:
        if team.member_limit is not None and counts.get(team.id, 0) >= team.member_limit:
            raise Validation(f"团队「{team.name}」在职人数已达上限")


def create_team(
    session: Session,
    *,
    name: str,
    description: str | None,
    profile: dict | None = None,
    actor: str,
) -> Team:
    normalized_name = required_text(name, message="团队名称不能为空")
    normalized_code = allocate_option_code(session, "team", "team", list(session.scalars(select(Team.code))))
    team = Team(code=normalized_code, name=normalized_name, description=description, **(profile or {}))
    session.add(team)
    session.flush()
    if session.connection().scalar(text("SELECT count(*) FROM teams")) == 1:
        # 允许空库先保持无团队模式；创建首个团队时，历史数据须在种子写入前归属。
        from scripts.maintenance.backfill_team_ownership import assign_history

        with Session(bind=session.connection(), join_transaction_mode="create_savepoint") as migration:
            with migration.begin():
                assign_history(migration, apply=True)
    # 使用同一数据库事务的保存点，避免污染创建人的团队会话。
    with Session(bind=session.connection(), join_transaction_mode="create_savepoint", autoflush=False) as setup:
        with setup.begin():
            bind_team(setup, team.id)
            seed_foundation(setup, actor=actor)
            seed_catalog(setup, actor=actor)
    record_audit(
        session,
        action=AuditAction.TEAM_CREATE,
        entity_type="team",
        entity_id=team.id,
        actor=actor,
        after=_team_snapshot(team),
    )
    return team


def update_team(
    session: Session,
    team_id: int,
    *,
    changes: Mapping[str, object],
    expected_revision: str | None = None,
    actor: str,
) -> Team:
    team = session.get(Team, team_id, with_for_update=True, populate_existing=True)
    if team is None:
        raise Validation("团队不存在")
    check_revision(expected_revision, TeamOut.model_validate(team, from_attributes=True).profile_revision(), "团队")
    unsupported = sorted(set(changes) - _TEAM_MUTABLE_FIELDS)
    if unsupported:
        raise Validation("团队更新字段不受支持", details={"fields": unsupported})
    normalized_changes = dict(changes)
    if "name" in normalized_changes:
        normalized_changes["name"] = required_text(
            normalized_changes["name"], message="团队名称不能为空"
        )
    if "is_active" in normalized_changes:
        normalized_changes["is_active"] = _required_bool(
            normalized_changes["is_active"], message="启用状态必须为布尔值"
        )
    limit = normalized_changes.get("member_limit")
    if isinstance(limit, int) and limit < member_counts(session).get(team.id, 0):
        raise Validation("人数上限不能低于当前在职人数")
    before = _team_snapshot(team)
    for key, value in normalized_changes.items():
        setattr(team, key, value)
    session.flush()
    if before["is_active"] != team.is_active or before["enabled_modules"] != team.enabled_modules:
        members = session.scalars(select(User).where(cast(User.team_ids, JSONB).contains([team.id])))
        release_inaccessible_followups(session, members, actor=actor)
    record_audit(
        session,
        action=AuditAction.TEAM_UPDATE,
        entity_type="team",
        entity_id=team.id,
        actor=actor,
        before=before,
        after=_team_snapshot(team),
    )
    return team
