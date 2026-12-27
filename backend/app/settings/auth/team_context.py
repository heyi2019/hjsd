"""从已验证身份选择唯一工作室。客户端只能在获准的团队中选择。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import PermissionDenied
from app.core.security import CurrentUser
from app.domain.users import Team
from app.shared.team_scope import bind_team


def fixed_team_filter(user: CurrentUser):
    """普通账号固定使用按编号排序的首个有效归属，未分组管理员沿用主工作室。"""
    if user.is_admin and not user.team_ids:
        return Team.code == "team_01"
    return Team.id.in_(user.team_ids)


def resolve_team_id(db: Session, user: CurrentUser, requested: str | None, *, organization: bool = False,
                development_alias: bool = False) -> int | None:
    fixed = None
    if not user.is_super_admin and len(user.team_ids) > 1:
        fixed = db.scalar(select(Team.id).where(fixed_team_filter(user), Team.is_active.is_(True))
                          .order_by(Team.id).limit(1))
        if fixed is None:
            raise PermissionDenied("账号没有可用工作室")
    if requested is not None:
        if not requested.isascii() or not requested.isdecimal() or len(requested) > 9:
            raise PermissionDenied("工作室选择无效")
        key = int(requested)
        if not user.is_super_admin:
            if len(user.team_ids) == 1:
                fixed = next(iter(user.team_ids))
            elif not user.team_ids and user.is_admin:
                fixed = db.scalar(select(Team.id).where(fixed_team_filter(user)))
            if key != fixed:
                raise PermissionDenied("仅超级管理员可切换工作室")
    elif fixed is not None:
        key = fixed
    elif len(user.team_ids) == 1:
        key = next(iter(user.team_ids))
    elif user.is_admin or development_alias:
        # 同一快照区分空库、缺少主工作室和主工作室停用，绝不回退到其他工作室。
        primary = Team.code == "team_01"
        team = db.execute(
            select(Team.id, Team.is_active, primary.label("is_primary"))
            .order_by(primary.desc().nulls_last()).limit(1)
        ).one_or_none()
        if team is None:
            return None
        if not team.is_primary:
            raise PermissionDenied("请明确选择工作室")
        if not team.is_active and not (organization and user.is_admin):
            raise PermissionDenied("工作室不存在或已停用")
        return team.id
    elif user.team_ids:
        raise PermissionDenied("请先选择一个所属工作室")
    elif db.scalar(select(Team.id).limit(1)) is None:
        return None
    else:
        raise PermissionDenied("账号尚未关联工作室，请联系管理员")
    if not db.scalar(select(Team.is_active).where(Team.id == key)) and not (organization and user.is_admin):
        raise PermissionDenied("工作室不存在或已停用")
    return key


def select_team(db: Session, user: CurrentUser, requested: str | None, *, organization: bool = False,
                development_alias: bool = False) -> None:
    key = resolve_team_id(db, user, requested, organization=organization, development_alias=development_alias)
    if key is not None:
        bind_team(db, key, organization=organization and user.is_admin, actor=user)
