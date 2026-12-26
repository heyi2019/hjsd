"""校验跟进人能在当前工作室看到并处理需求，不改变需求归属。"""
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.errors import AuthError, Conflict, PermissionDenied, Validation
from app.core.security import PERM_LEAD_UPDATE
from app.domain.users import User
from app.settings.auth.session import current_for_account
from app.settings.auth.team_context import select_team
from app.shared.scope import owner_scope_ids
from app.shared.team_scope import current_team


def lock_followup_employee(session: Session, employee_id: int) -> User | None:
    # 停用先锁员工再交接需求。编辑、认领已锁需求，遇到相反锁序立即提示重试。
    try:
        return session.scalar(select(User).where(User.id == employee_id)
                              .with_for_update(read=True, nowait=True).execution_options(populate_existing=True))
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict("跟进人资料正在变更，请刷新后重试") from exc
        raise


def check_followup_assignment(session: Session, employee_id: int | None, owner_id: int | None) -> None:
    if employee_id is None:
        return
    employee = lock_followup_employee(session, employee_id)
    team_id = current_team(session)
    if not employee or not employee.is_active or (team_id is not None and team_id not in employee.team_ids):
        raise Validation("请选择当前工作室的在职跟进人")
    try:
        # 按登录流程先计算账号全部团队的权限交集，再核实能进入本工作室。
        # 仅组织授权读取使用同一事务下的独立会话，不改变业务会话的工作室边界。
        if team_id is not None and len(employee.team_ids) > 1:
            with Session(bind=session.connection(), join_transaction_mode="rollback_only") as auth:
                recipient = current_for_account(employee, auth, lock_grants=True)
                select_team(auth, recipient, str(team_id))
        else:
            recipient = current_for_account(employee, session, lock_grants=True)
    except (AuthError, PermissionDenied) as exc:
        raise Validation("跟进人无法进入当前工作室，请改选可处理需求的员工") from exc
    if not {"lead.read", PERM_LEAD_UPDATE} <= recipient.permissions:
        raise Validation("跟进人缺少需求查看或编辑权限，请改选有权限的员工")
    owners = owner_scope_ids(session, recipient)
    if owners is not None and owner_id not in owners:
        raise Validation("跟进人看不到这条需求，请改选有查看范围的员工，或清空跟进人后保存")
