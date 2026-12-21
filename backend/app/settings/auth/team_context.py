"""从已验证身份选择唯一工作室。客户端只能在获准的团队中选择。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import PermissionDenied
from app.core.security import CurrentUser
from app.domain.users import Team
from app.shared.team_scope import bind_team


def select_team(db: Session, user: CurrentUser, requested: str | None, *, organization: bool = False,
                development_alias: bool = False) -> None:
    if requested is not None:
        if not requested.isascii() or not requested.isdecimal() or len(requested) > 9:
            raise PermissionDenied("工作室选择无效")
        key = int(requested)
        if not user.is_admin and key not in user.team_ids:
            raise PermissionDenied("无权访问该工作室")
    elif len(user.team_ids) == 1:
        key = next(iter(user.team_ids))
    elif user.is_admin or development_alias:
        key = db.scalar(select(Team.id).where(Team.code == "team_01"))
        if key is None:
            if db.scalar(select(Team.id).limit(1)) is None:
                return
            raise PermissionDenied("请明确选择工作室")
    elif user.team_ids:
        raise PermissionDenied("请先选择一个所属工作室")
    elif db.scalar(select(Team.id).limit(1)) is None:
        return
    else:
        raise PermissionDenied("账号尚未关联工作室，请联系管理员")
    if not db.scalar(select(Team.is_active).where(Team.id == key)) and not (organization and user.is_admin):
        raise PermissionDenied("工作室不存在或已停用")
    bind_team(db, key, organization=organization and user.is_admin)
