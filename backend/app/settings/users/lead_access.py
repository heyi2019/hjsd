"""跟进人权限判断，以及组织授权调整后的待办回收。"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable

from sqlalchemy import func, or_, select
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.errors import AuthError, Conflict, PermissionDenied, Validation
from app.core.security import PERM_LEAD_UPDATE
from app.domain.enums import AuditAction, LeadStatus
from app.domain.parties import CustomerLead
from app.domain.users import User
from app.settings.auth.session import current_for_account
from app.settings.auth.team_context import select_team
from app.shared.audit import record_audit
from app.shared.scope import owner_scope_ids
from app.shared.team_scope import bind_team, current_team


def followup_owner_ids(db: Session, employee: User | None, *, lock: bool) -> set[int] | None:
    """返回跟进人可处理需求的归属人范围，None 表示全部。"""
    team_id = current_team(db)
    if not employee or not employee.is_active or (team_id is not None and team_id not in employee.team_ids):
        raise Validation("请选择当前工作室的在职跟进人")
    # 内置角色首次被修改前没有可锁的角色行。共享锁与角色维护的独占锁互斥。
    if lock and not db.scalar(select(func.pg_try_advisory_xact_lock_shared(1212831575, 4))):
        raise Conflict("角色权限正在变更，请刷新后重试")
    try:
        # 先按登录口径取所有团队的授权交集，再固定到实际工作室计算归属范围。
        with Session(bind=db.connection(), join_transaction_mode="rollback_only") as auth:
            recipient = current_for_account(employee, auth, lock_grants=lock)
            if team_id is not None:
                select_team(auth, recipient, str(team_id))
            if not {"lead.read", PERM_LEAD_UPDATE} <= recipient.permissions:
                raise Validation("跟进人缺少需求查看或编辑权限，请改选有权限的员工")
            return owner_scope_ids(auth, recipient)
    except (AuthError, PermissionDenied) as exc:
        raise Validation("跟进人无法进入当前工作室，请改选可处理需求的员工") from exc


def release_inaccessible_followups(
    session: Session, employees: Iterable[User], *, actor: str,
    former_teams: Iterable[int] = (), departing_owner: int | None = None,
) -> None:
    """以调整后的授权复核各原工作室待办。归属人离组也可能影响同事的团队可见范围。"""
    by_team: dict[int | None, set[int]] = defaultdict(set)
    departed = set(former_teams)
    for employee in employees:
        for team_id in set(employee.team_ids or []) | departed or {current_team(session)}:
            by_team[team_id].add(employee.id)
    for team_id, employee_ids in by_team.items():
        with Session(bind=session.connection(), join_transaction_mode="rollback_only") as db:
            bind_team(db, team_id)
            affected = CustomerLead.followup_user_id.in_(employee_ids)
            if team_id in departed and departing_owner is not None:
                affected = or_(affected, CustomerLead.owner_id == departing_owner)
            # 需求编辑先锁需求、再读取授权，组织维护持有相反方向的锁，遇到竞争直接重试。
            try:
                leads = db.scalars(select(CustomerLead).where(
                    CustomerLead.team_id == team_id, CustomerLead.status == LeadStatus.OPEN.value,
                    CustomerLead.followup_user_id.is_not(None), affected,
                ).order_by(CustomerLead.id).with_for_update(nowait=True)).all()
            except OperationalError as exc:
                if getattr(exc.orig, "sqlstate", None) == "55P03":
                    raise Conflict("客户需求正在变更，请刷新后重试") from exc
                raise
            scopes: dict[int, set[int] | None] = {}
            for lead in leads:
                assigned = lead.followup_user_id
                if assigned not in scopes:
                    try:
                        scopes[assigned] = followup_owner_ids(db, db.get(User, assigned), lock=False)
                    except Validation:
                        scopes[assigned] = set()
                owners = scopes[assigned]
                if owners is None or lead.owner_id in owners:
                    continue
                lead.followup_user_id = None
                lead.updated_by = actor
                record_audit(
                    db, action=AuditAction.LEAD_UPDATE, entity_type="lead", entity_id=lead.lead_no,
                    actor=actor, before={"followup_user_id": assigned}, after={"followup_user_id": None},
                    reason="跟进人权限或可见范围变更，退回未分配",
                )
                cached = session.identity_map.get(session.identity_key(CustomerLead, lead.id))
                if cached is not None:
                    session.expire(cached)
