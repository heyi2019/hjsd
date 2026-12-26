"""用户创建、资料维护与停用交接。"""
from __future__ import annotations

from collections.abc import Mapping
from contextlib import ExitStack
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.shared.team_scope import bind_team, current_team
from app.core.write_revision import check_revision, write_revision
from app.core.errors import Validation
from app.core.security import ALL_ROLES, OWNER_SCOPES, ADMIN_ROLES
from app.core.tokens import hash_password
from app.domain.enums import AuditAction, LeadStatus, OrderStatus
from app.domain.parties import CustomerLead
from app.domain.trade_models.order import Order
from app.domain.users import CustomRole, User
from app.settings.auth.account_output import user_snapshot
from app.settings.auth.account_validation import claim_username, required_password, required_text
from app.settings.users.lead_access import release_inaccessible_followups
from app.settings.users.teams import check_capacity
from app.settings.users._validation import (
    _USER_MUTABLE_FIELDS,
    _check_phone_unique,
    _check_pool_ids,
    _check_team_ids,
    _optional_phone,
    _required_bool,
    _validate_handover_target,
    _validate_id_list,
)


def _valid_role(session: Session, role: object) -> bool:
    if not isinstance(role, str):
        return False
    if role in ADMIN_ROLES:
        return True
    session.execute(select(func.pg_advisory_xact_lock(1212831575, 4)))
    record = session.scalar(select(CustomRole).where(CustomRole.code == role).with_for_update())
    return (record is None and role in ALL_ROLES) or (record is not None and record.is_active and not record.is_deleted)


def create_user(
    session: Session,
    *,
    username: str,
    display_name: str,
    password: str,
    role: str,
    owner_scope: str,
    pool_ids: list[int],
    team_ids: list[int],
    phone: str | None,
    note: str | None,
    actor: str,
) -> User:
    if not _valid_role(session, role):
        raise Validation("无效角色")
    if not isinstance(owner_scope, str) or owner_scope not in OWNER_SCOPES:
        raise Validation("无效数据范围")
    normalized_username = required_text(username, message="用户名不能为空")
    normalized_display_name = required_text(display_name, message="显示名称不能为空")
    password = required_password(password)
    pool_ids = _validate_id_list(pool_ids, label="资金账户") or []
    team_ids = _validate_id_list(team_ids, label="团队") or []
    claim_username(session, normalized_username)
    phone = _optional_phone(phone)
    _check_phone_unique(session, phone)
    _check_pool_ids(session, pool_ids)
    _check_team_ids(session, team_ids)
    check_capacity(session, team_ids)
    user = User(
        username=normalized_username,
        display_name=normalized_display_name,
        password_hash=hash_password(password),
        role=role,
        owner_scope=owner_scope,
        phone=phone,
        hired_on=date.today(),
        note=note,
        pool_ids=pool_ids,
        team_ids=team_ids,
        must_change_password=True,
    )
    session.add(user)
    session.flush()
    record_audit(
        session,
        action=AuditAction.USER_CREATE,
        entity_type="user",
        entity_id=user.id,
        actor=actor,
        after=user_snapshot(user),
    )
    return user


def _prepare_deactivation(session: Session, user: User, changes: Mapping[str, object], actor: str) -> list[Order]:
    """账号整体停用，各所属工作室在同一事务中释放其待办，原工作室仍负责订单交接。"""
    current = current_team(session)
    with ExitStack() as stack:
        # 与转单统一锁顺序，先锁需求再锁订单。单独绑定工作室保证同号需求的审计不串档。
        pending: list[tuple[Session, CustomerLead]] = []
        for team_id in sorted(set(user.team_ids or [])) or [current]:
            db = session
            if team_id != current:
                db = stack.enter_context(Session(bind=session.connection(), join_transaction_mode="rollback_only"))
                bind_team(db, team_id)
            leads = db.scalars(
                select(CustomerLead).where(
                    CustomerLead.team_id == team_id, CustomerLead.followup_user_id == user.id,
                    CustomerLead.status == LeadStatus.OPEN.value,
                ).order_by(CustomerLead.id).with_for_update().execution_options(populate_existing=True)
            ).all()
            pending.extend((db, lead) for lead in leads)
        active_orders = session.scalars(
            select(Order).where(
                Order.owner_id == user.id,
                Order.status.in_([
                    OrderStatus.ACTIVE.value,
                    OrderStatus.INSTALLMENT.value,
                ]),
            ).order_by(Order.id).with_for_update().execution_options(populate_existing=True)
        ).all()
        has_handover = changes.get("handover_user_id") is not None
        has_retention_note = bool(changes.get("handover_note"))
        if active_orders and not has_handover and not has_retention_note:
            raise Validation(
                "停用前必须转交或明确保留进行中订单",
                details={"active_order_count": len(active_orders)},
            )
        # 订单接手人未必有权处理需求。只释放进行中的跟进任务，保留数据归属和排期。
        for db, lead in pending:
            lead.followup_user_id = None
            lead.updated_by = actor
            record_audit(
                db, action=AuditAction.LEAD_UPDATE, entity_type="lead", entity_id=lead.lead_no,
                actor=actor, before={"followup_user_id": user.id}, after={"followup_user_id": None},
                reason="跟进人停用，退回未分配",
            )
        return list(active_orders)


def update_user(
    session: Session,
    user_id: int,
    *,
    changes: Mapping[str, object],
    expected_revision: str | None = None,
    actor: str,
) -> User:
    # 与建单的负责人共享锁互斥。双向交接按同一顺序锁人，避免互相等待。
    ids = {user_id}
    recipient = changes.get("handover_user_id")
    if isinstance(recipient, int) and not isinstance(recipient, bool) and 0 < recipient <= 2147483647:
        ids.add(recipient)
    users = {row.id: row for row in session.scalars(
        select(User).where(User.id.in_(ids)).order_by(User.id)
        .with_for_update(key_share=True).execution_options(populate_existing=True)
    )}
    user = users.get(user_id)
    if user is None:
        raise Validation("用户不存在")
    check_revision(expected_revision, write_revision(user.id, user_snapshot(user)), "用户资料")
    unsupported = sorted(set(changes) - _USER_MUTABLE_FIELDS)
    if unsupported:
        raise Validation("用户更新字段不受支持", details={"fields": unsupported})
    handover_fields = {"handover_user_id", "handover_note"} & set(changes)
    if handover_fields and changes.get("is_active") is not False:
        raise Validation("交接字段只能随停用提交", details={"fields": sorted(handover_fields)})
    if "pool_ids" in changes:
        changes = {**changes, "pool_ids": _validate_id_list(changes["pool_ids"], label="资金账户")}
    if "team_ids" in changes:
        changes = {**changes, "team_ids": _validate_id_list(changes["team_ids"], label="团队")}
    _check_pool_ids(session, changes.get("pool_ids") if "pool_ids" in changes else None)  # type: ignore[arg-type]
    _check_team_ids(session, changes.get("team_ids") if "team_ids" in changes else None)  # type: ignore[arg-type]
    if "role" in changes and (
        not _valid_role(session, changes["role"])
    ):
        raise Validation("无效角色")
    if "owner_scope" in changes and (
        not isinstance(changes["owner_scope"], str)
        or changes["owner_scope"] not in OWNER_SCOPES
    ):
        raise Validation("无效数据范围")
    normalized_changes = dict(changes)
    if "display_name" in normalized_changes:
        normalized_changes["display_name"] = required_text(
            normalized_changes["display_name"], message="显示名称不能为空"
        )
    if "is_active" in normalized_changes:
        normalized_changes["is_active"] = _required_bool(
            normalized_changes["is_active"], message="启用状态必须为布尔值"
        )
    if "phone" in normalized_changes:
        normalized_changes["phone"] = _optional_phone(normalized_changes["phone"])
        _check_phone_unique(
            session, normalized_changes["phone"], exclude_user_id=user.id
        )
    if "handover_user_id" in normalized_changes and normalized_changes["handover_user_id"] is not None:
        _validate_handover_target(session, user.id, normalized_changes["handover_user_id"])
    if "handover_note" in normalized_changes and normalized_changes["handover_note"] is not None:
        normalized_changes["handover_note"] = required_text(
            normalized_changes["handover_note"], message="交接说明不能为空"
        )
    deactivating = normalized_changes.get("is_active") is False and user.is_active
    active_orders = _prepare_deactivation(session, user, normalized_changes, actor) if deactivating else []
    before = user_snapshot(user)
    handover_target = normalized_changes.get("handover_user_id")
    if deactivating and handover_target is not None:
        for order in active_orders:
            order_before = {"owner_id": order.owner_id}
            order.owner_id = handover_target
            order.updated_by = actor
            session.flush()
            record_audit(
                session,
                action=AuditAction.USER_HANDOVER,
                entity_type="order",
                entity_id=order.order_no,
                actor=actor,
                before=order_before,
                after={"owner_id": order.owner_id, "handover_user_id": handover_target},
            )
    if deactivating:
        normalized_changes["deactivated_on"] = date.today()
    elif normalized_changes.get("is_active") is True:
        normalized_changes["deactivated_on"] = None
    if normalized_changes.get("is_active", user.is_active):
        target = normalized_changes.get("team_ids", user.team_ids) or []
        previous = user.team_ids if user.is_active else []
        check_capacity(session, sorted(set(target) - set(previous)))
    former_teams = set(user.team_ids or [])
    access_changed = any(
        key in normalized_changes and normalized_changes[key] != getattr(user, key)
        for key in ("owner_scope", "role", "team_ids")
    )
    for key, value in normalized_changes.items():
        setattr(user, key, value)
    session.flush()
    if access_changed:
        release_inaccessible_followups(
            session, [user], actor=actor, former_teams=former_teams - set(user.team_ids or []),
            departing_owner=user.id,
        )
    record_audit(
        session,
        action=AuditAction.USER_UPDATE,
        entity_type="user",
        entity_id=user.id,
        actor=actor,
        before=before,
        after=user_snapshot(user),
    )
    if deactivating:
        record_audit(
            session,
            action=AuditAction.USER_DEACTIVATE,
            entity_type="user",
            entity_id=user.id,
            actor=actor,
            before=before,
            after=user_snapshot(user),
        )
    return user
