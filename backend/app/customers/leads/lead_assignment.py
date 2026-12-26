"""校验跟进人能在当前工作室看到并处理需求，不改变需求归属。"""
from sqlalchemy import select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.errors import Conflict, PermissionDenied, Validation
from app.domain.users import User
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, LeadStatus
from app.domain.parties import CustomerLead
from app.shared.audit import record_audit
from .leads_queries import get_lead
from app.settings.users.lead_access import followup_owner_ids


def lock_followup_employee(session: Session, employee_id: int) -> User | None:
    # 停用先锁员工再交接需求。编辑、认领已锁需求，遇到相反锁序立即提示重试。
    try:
        return session.scalar(select(User).where(User.id == employee_id)
                              .with_for_update(read=True, nowait=True).execution_options(populate_existing=True))
    except OperationalError as exc:
        if getattr(exc.orig, "sqlstate", None) == "55P03":
            raise Conflict("跟进人资料正在变更，请刷新后重试") from exc
        raise


def check_followup_assignment(session: Session, employee_id: int | None, owner_id: int | None) -> User | None:
    if employee_id is None:
        return None
    employee = lock_followup_employee(session, employee_id)
    if employee and employee.owner_scope == "TEAM" and owner_id is not None and owner_id != employee_id:
        # 归属人的团队也决定跟进人的可见范围，不能与离组交错提交。
        lock_followup_employee(session, owner_id)
    owners = followup_owner_ids(session, employee, lock=True)
    if owners is not None and owner_id not in owners:
        raise Validation("跟进人看不到这条需求，请改选有查看范围的员工，或清空跟进人后保存")
    return employee


def claim_lead(session: Session, lead_id: int, user: CurrentUser) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        raise Conflict("需求已结束，无法认领")
    account = check_followup_assignment(session, user.id, lead.owner_id)
    if not account or not account.is_active or account.username != user.username:
        raise PermissionDenied("请使用本人的在职员工账号认领")
    if lead.followup_user_id == user.id:
        return lead
    if lead.followup_user_id is not None:
        employee = session.get(User, lead.followup_user_id)
        name = employee.display_name if employee else "其他员工"
        raise Conflict(f"该需求已由{name}认领")
    lead.followup_user_id = user.id
    lead.updated_by = user.username
    record_audit(session, action=AuditAction.LEAD_CLAIM, entity_type="lead", entity_id=lead.lead_no,
                 actor=user.username, before={"followup_user_id": None}, after={"followup_user_id": user.id})
    return lead
