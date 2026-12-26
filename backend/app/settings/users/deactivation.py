"""账号停用时，在同一事务中按业务记录原归属交接订单、退回待跟进需求。"""
from __future__ import annotations

from collections.abc import Sequence
from contextlib import ExitStack

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import AuthError, PermissionDenied, Validation
from app.core.security import PERM_ORDER_READ
from app.core.write_revision import write_revision
from app.domain.enums import AuditAction, LeadStatus, OrderStatus
from app.domain.parties import CustomerLead
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.settings.auth.account_validation import required_text
from app.settings.auth.session import current_for_account
from app.settings.auth.team_context import resolve_team_id
from app.settings.users._validation import _validate_handover_target
from app.settings.users.schemas import TeamHandover
from app.shared.audit import record_audit
from app.shared.team_scope import bind_team, current_team


def _can_receive(session: Session, recipient: User, team_id: int | None, *, lock: bool) -> bool:
    if team_id is not None and team_id not in (recipient.team_ids or []):
        return False
    try:
        current = current_for_account(recipient, session, lock_grants=lock)
        requested = str(team_id) if team_id is not None else None
        return current.has(PERM_ORDER_READ) and resolve_team_id(session, current, requested) == team_id
    except (AuthError, PermissionDenied):
        return False


def _recipient_ids(session: Session, user: User, team_id: int | None) -> list[int]:
    query = select(User).where(User.is_active.is_(True), User.id != user.id).order_by(User.id)
    # 同一角色与工作室组合共用预览结果，提交时对选中账号重新校验。
    eligible: dict[tuple[str, frozenset[int]], bool] = {}
    result = []
    for member in session.scalars(query):
        key = (member.role, frozenset(member.team_ids or []))
        if key not in eligible:
            eligible[key] = _can_receive(session, member, team_id, lock=False)
        if eligible[key]:
            result.append(member.id)
    return result


def _plan(
    session: Session, user: User, groups: dict[int | None, list[Order]], changes: dict,
    handovers: Sequence[TeamHandover] | None, delegated: bool,
) -> dict[int | None, TeamHandover]:
    """所有工作室校验完毕才执行。单组旧请求只能代表当前工作室。"""
    if delegated and (groups or handovers is not None):
        raise Validation("该账号有待交接订单，请联系管理员办理停用")
    if not groups:
        if handovers is not None or changes.get("handover_user_id") is not None or changes.get("handover_note") is not None:
            raise Validation(
                "在途订单范围已变化，当前无在途订单，请重新办理停用",
                details={"active_order_count": 0, "handover_groups": []},
            )
        return {}
    # 同组笔数不变也可能已换单。用加锁后的订单集合比对管理员实际确认的范围。
    revisions = {team_id: write_revision(sorted(row.id for row in orders))
                 for team_id, orders in groups.items()}
    grouped_request = handovers is not None
    if handovers is None:
        target, note = changes.get("handover_user_id"), changes.get("handover_note")
        handovers = ([TeamHandover(team_id=current_team(session), handover_user_id=target, handover_note=note)]
                     if target is not None or note else [])
    plans = {item.team_id: item for item in handovers}
    if (len(plans) != len(handovers) or plans.keys() != groups.keys()
            or (grouped_request and any(item.expected_revision != revisions[key] for key, item in plans.items()))):
        raise Validation(
            "在途订单范围已变化，请重新核对交接" if grouped_request else "停用前必须转交或明确保留进行中订单",
            details={"active_order_count": sum(map(len, groups.values())), "handover_groups": [
                {"team_id": team_id, "active_order_count": len(orders), "revision": revisions[team_id],
                 "recipient_ids": _recipient_ids(session, user, team_id)}
                for team_id, orders in groups.items()
            ]},
        )
    for team_id, item in plans.items():
        if item.handover_user_id is not None:
            recipient = _validate_handover_target(session, user.id, item.handover_user_id)
            if not _can_receive(session, recipient, team_id, lock=True):
                raise Validation("交接人须属于订单所在工作室，能进入该工作室并具有订单查看权限")
        else:
            required_text(item.handover_note, message="请为每个工作室选择交接人或填写保留说明")
    return plans


def process_deactivation(
    session: Session, user: User, changes: dict, actor: str, *,
    handovers: Sequence[TeamHandover] | None, delegated: bool,
) -> None:
    # 人员已锁定。仅按待停用账号定位业务归属，兼顾人员离组前的旧单。
    orders, leads = Order.__table__.c, CustomerLead.__table__.c
    active = [OrderStatus.ACTIVE.value, OrderStatus.INSTALLMENT.value]
    teams = session.scalars(
        select(orders.team_id).where(orders.owner_id == user.id, orders.status.in_(active)).union(
            select(leads.team_id).where(leads.followup_user_id == user.id, leads.status == LeadStatus.OPEN.value)
        )
    ).all()
    with ExitStack() as stack:
        sessions: dict[int | None, Session] = {}
        pending: list[tuple[Session, CustomerLead]] = []
        # 与转单一致，先锁需求，再锁订单。每个工作室单独绑定，禁止同号业务串档。
        for team_id in sorted(teams, key=lambda key: key or 0):
            db = session
            if team_id != current_team(session):
                db = stack.enter_context(Session(bind=session.connection(), join_transaction_mode="rollback_only"))
                bind_team(db, team_id)
            sessions[team_id] = db
            rows = db.scalars(
                select(CustomerLead).where(
                    CustomerLead.team_id == team_id, CustomerLead.followup_user_id == user.id,
                    CustomerLead.status == LeadStatus.OPEN.value,
                ).order_by(CustomerLead.id).with_for_update().execution_options(populate_existing=True)
            )
            pending.extend((db, lead) for lead in rows)
        groups: dict[int | None, list[Order]] = {}
        for team_id, db in sessions.items():
            owned = list(db.scalars(
                select(Order).where(Order.team_id == team_id, Order.owner_id == user.id, Order.status.in_(active))
                .order_by(Order.id).with_for_update().execution_options(populate_existing=True)
            ))
            if owned:
                groups[team_id] = owned
        plans = _plan(session, user, groups, changes, handovers, delegated)
        if handovers is not None:
            # 用户档案仅容纳单一交接人。多组处理结果以每张原始订单的审计为准。
            single = handovers[0] if len(handovers) == 1 else None
            changes["handover_user_id"] = single.handover_user_id if single else None
            changes["handover_note"] = single.handover_note if single else "按工作室分别处理，详见订单交接记录"
        else:
            changes.setdefault("handover_user_id", None)
            changes.setdefault("handover_note", None)
        for db, lead in pending:
            lead.followup_user_id = None
            lead.updated_by = actor
            record_audit(
                db, action=AuditAction.LEAD_UPDATE, entity_type="lead", entity_id=lead.lead_no,
                actor=actor, before={"followup_user_id": user.id}, after={"followup_user_id": None},
                reason="跟进人停用，退回未分配",
            )
        for team_id, owned in groups.items():
            item = plans[team_id]
            for order in owned:
                if item.handover_user_id is not None:
                    order.owner_id = item.handover_user_id
                    order.updated_by = actor
                record_audit(
                    sessions[team_id], action=AuditAction.USER_HANDOVER, entity_type="order",
                    entity_id=order.order_no, actor=actor, before={"owner_id": user.id},
                    after={"owner_id": order.owner_id, "handover_user_id": item.handover_user_id},
                    reason=item.handover_note,
                )
