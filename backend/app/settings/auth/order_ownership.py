"""建单、导入、分期回收和停用交接共用的入库操作人资格。"""
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.errors import AuthError, Conflict, PermissionDenied, Validation
from app.core.security import PERM_ORDER_READ
from app.domain.users import User
from app.settings.auth.session import current_for_account
from app.settings.auth.team_context import resolve_team_id
from app.shared.team_scope import current_team


def can_receive_order(session: Session, recipient: User, team_id: int | None, *, lock: bool) -> bool:
    if not recipient.is_active or (team_id is not None and team_id not in (recipient.team_ids or [])):
        return False
    try:
        # 业务会话只可见当前团队。另用同一事务读取完整授权交集，不改变业务会话的隔离范围。
        with Session(bind=session.connection(), join_transaction_mode="rollback_only") as auth:
            current = current_for_account(recipient, auth, lock_grants=lock)
            requested = str(team_id) if team_id is not None else None
            return current.has(PERM_ORDER_READ) and resolve_team_id(auth, current, requested) == team_id
    except (AuthError, PermissionDenied):
        return False


def require_order_operator(session: Session, operator_id: int, *, lock: bool = True, nowait: bool = False) -> None:
    if isinstance(operator_id, bool) or not isinstance(operator_id, int) or operator_id <= 0:
        raise Validation("入库操作人 ID 必须为正整数", details={"field": "business_responsible_ids", "value": operator_id})
    details = {"field": "business_responsible_ids", "operator_id": operator_id}
    try:
        owner = session.get(User, operator_id, with_for_update={"read": True, "nowait": nowait} if lock else None,
                            populate_existing=True)
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict("入库操作人资料正在变更，请刷新后重试") from exc
        raise
    if owner is None:
        raise Validation("入库操作人不存在", details=details)
    if not owner.is_active:
        raise Validation("入库操作人必须是启用用户", details=details)
    if not can_receive_order(session, owner, current_team(session), lock=lock):
        raise Validation("入库操作人须能进入当前工作室并具有订单查看权限", details=details)
