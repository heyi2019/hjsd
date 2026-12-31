"""请求和独立后台会话的单团队边界。团队授权决定动作，本模块决定记录归属。"""
from __future__ import annotations

from sqlalchemy import cast, event, inspect, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session, with_loader_criteria

from app.core.errors import PermissionDenied
from app.core.security import CurrentUser
from app.domain.base import TeamOwnershipMixin
from app.domain.users import Team, User

_SCOPE = "erp_team_id"
_READ_FILTERS = "erp_team_read_filters"
_PLATFORM = "erp_platform_organization"
_PLATFORM_ACTOR = "erp_platform_actor_id"


def current_team(db: Session) -> int | None:
    return db.info.get(_SCOPE)


def reset_scope(db: Session) -> None:
    """鉴权前清理上一请求的范围，尤其是复用同一事务的调用方。"""
    db.info.pop(_READ_FILTERS, None)
    db.info.pop(_SCOPE, None)
    db.info.pop(_PLATFORM, None)
    db.info.pop(_PLATFORM_ACTOR, None)


def bind_team(db: Session, team_id: int | None, *, organization: bool = False, actor: CurrentUser | None = None) -> None:
    if team_id is None:
        reset_scope(db)
        return
    if team_id <= 0:
        raise PermissionDenied("无效的工作室")
    # Session.get 可能命中身份缓存，不经过查询事件。
    for obj in list(db.identity_map.values()):
        if not isinstance(obj, (TeamOwnershipMixin, User, Team)):
            continue
        state = inspect(obj)
        if isinstance(obj, TeamOwnershipMixin):
            outside = state.dict.get("team_id") != team_id
        elif isinstance(obj, Team):
            outside = not organization and state.identity != (team_id,)
        else:
            outside = not organization and team_id not in (state.dict.get("team_ids") or [])
        if outside:
            if obj in db.dirty or obj in db.deleted:
                raise PermissionDenied("存在未完成的其他工作室写入")
            db.expunge(obj)
    db.info.pop(_READ_FILTERS, None)
    db.info.update({_SCOPE: team_id, _PLATFORM: organization,
                    _PLATFORM_ACTOR: actor.id if actor and actor.is_super_admin else None})


def inherit_team(source: Session, target: Session) -> None:
    bind_team(target, current_team(source))


def active_team_filter(column):
    """调度器领取任务前校验工作室，只有未启用团队的旧库可运行无归属任务。"""
    active = select(Team.id).where(Team.is_active.is_(True))
    return column.in_(active) | (column.is_(None) & ~select(Team.id).exists())


def team_filter(db: Session, table):
    """Core 表、导入快照等不经过 ORM 实体的语句显式使用。"""
    key = current_team(db)
    return table.c.team_id == key if key is not None and "team_id" in table.c else True


@event.listens_for(Session, "do_orm_execute")
def _restrict_queries(state):
    key = current_team(state.session)
    if key is None:
        return
    if state.is_insert or state.is_update:
        stmt = state.statement
        if "team_id" in stmt.table.c:
            # 禁止显式改写归属，包括批量参数和 PostgreSQL 多行 VALUES。
            rows = [getattr(stmt, "_values", None) or {}]
            for batch in getattr(stmt, "_multi_values", ()):
                rows.extend(batch)
            params = state.parameters
            if params:
                rows.extend(params if isinstance(params, list) else [params])
            for values in rows:
                if any(getattr(col, "key", col) == "team_id" for col in values):
                    raise PermissionDenied("团队归属由系统自动分配")
    if state.is_insert:
        state.update_execution_options(erp_team_id=key)
        return
    if state.is_update or state.is_delete:
        table = state.statement.table
        if "team_id" in table.c:
            state.statement = state.statement.where(table.c.team_id == key)
        return
    if not state.is_select or not state.is_orm_statement:
        return
    # 只在当前绑定期复用 ORM 条件，不缓存查询结果。重新绑定或解除范围时丢弃。
    info = state.session.info
    filters = info.get(_READ_FILTERS)
    if filters is None:
        filters = (with_loader_criteria(TeamOwnershipMixin, lambda row: row.team_id == key,
                                        include_aliases=True, propagate_to_loaders=False),)
        if not info.get(_PLATFORM):
            filters += (
                with_loader_criteria(User, cast(User.team_ids, JSONB).contains([key]), include_aliases=True),
                with_loader_criteria(Team, Team.id == key, include_aliases=True),
            )
        info[_READ_FILTERS] = filters
    state.statement = state.statement.options(*filters)


@event.listens_for(Session, "before_flush")
def _assign_ownership(db, flush_context, instances):
    key = current_team(db)
    if key is None:
        return
    references = {}
    for row in db.new | db.dirty | db.deleted:
        if not isinstance(row, TeamOwnershipMixin):
            continue
        if row in db.new and row.team_id is None:
            row.team_id = key
        if row.team_id != key or (row not in db.new and inspect(row).attrs.team_id.history.has_changes()):
            raise PermissionDenied("不能跨工作室写入或转移记录")
        if row in db.deleted:
            continue
        for fk in row.__table__.foreign_keys:
            target = fk.column.table
            if "team_id" not in target.c and target is not User.__table__:
                continue
            if row not in db.new and not inspect(row).attrs[fk.parent.key].history.has_changes():
                continue
            value = getattr(row, fk.parent.key)
            # 平台账号可在选定工作室保存本人的个人记录，业务经办人与其他账号关联仍检查团队成员资格。
            if (value is not None and value == db.info.get(_PLATFORM_ACTOR)
                    and target is User.__table__ and fk.parent.info.get("personal_actor")):
                continue
            if value is not None:
                references.setdefault(fk.column, set()).add(value)
    for column, values in references.items():
        table = column.table
        allowed = (cast(table.c.team_ids, JSONB).contains([key]) if table is User.__table__
                   else table.c.team_id == key)
        actual = set(db.connection().scalars(select(column).where(column.in_(values), allowed)))
        if actual != values:
            raise PermissionDenied("关联记录不存在或不属于当前工作室")
