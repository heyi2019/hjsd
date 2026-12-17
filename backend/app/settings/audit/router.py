"""audit.router：审计日志查询（BAS-05-03）。只读，且 details 不含敏感字段。"""
from __future__ import annotations

from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import String, and_, cast, false, func, or_, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import (
    PERM_AUDIT_READ,
    PERM_PAYROLL_READ,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.domain.users import User
from app.shared.user_identity import actor_display_names, actor_names
from app.settings.audit import schemas

router = APIRouter(tags=["audit"])
read_access = require_permissions(PERM_AUDIT_READ)


_RETIRED_ACTIONS = {
    "INSTALLMENT_PAYMENT_PENDING",
    "INSTALLMENT_PAYMENT_LINK",
    "INSTALLMENT_PAYMENT_PENDING_CANCEL",
    "INSTALLMENT_CANCEL_PENDING",
    "INSTALLMENT_CANCEL_PENDING_DISCARD",
    "PAYROLL_ADJUSTMENT",
    "PAYROLL_ADJUSTMENT_DELETE",
    "PAYROLL_PAYMENT_VOID",
    "WECHAT_ATTACHMENT_UPLOAD",
    "ACCOUNT_DELETE",
    "ORDER_DELETE",
    "EVENT_CREATE",
    "DEPOSIT_DELETE",
    "DEPOSIT_CANCEL",
    "REBATE_DELETE",
    "REBATE_SETTLE",
    "REBATE_REVERSE",
    "REBATE_VOID",
    "CASHFLOW_REVERSE",
    "FIELD_DEFINITION_CHANGE",
    "EXCEPTION_APPROVE",
    "ROUTE_UPDATE",
    "DEV_NOTE_NORMALIZE",
    "DEV_LABEL_NORMALIZE",
    "IMPORT_CORRECTION",
}


def _visible_audit(stmt, user: CurrentUser):
    if not user.is_admin and user.owner_scope != "ALL":
        allowed = [str(value) for value in user.pool_ids]
        hidden = select(Cashflow.flow_no).where(Cashflow.pool_id.not_in(user.pool_ids))
        stmt = stmt.where(~and_(AuditLog.entity_type.in_(("cashflow", "inventory_cashflow_edit")),
                                AuditLog.entity_id.in_(hidden)))
        # 老快照没有账户字段，按关联业务排除不可见账户及跨账户汇总。
        for entity, source in (("deposit", "DEPOSIT"), ("installment", "INSTALLMENT")):
            blocked = select(Cashflow.source_id).where(Cashflow.source_type == source,
                Cashflow.source_id.is_not(None), Cashflow.pool_id.not_in(user.pool_ids))
            stmt = stmt.where(~and_(AuditLog.entity_type == entity, AuditLog.entity_id.in_(blocked)))
        blocked_events = select(cast(OrderEvent.id, String)).where(OrderEvent.pool_id.not_in(user.pool_ids),
                                                                    OrderEvent.pool_id.is_not(None))
        stmt = stmt.where(~and_(AuditLog.entity_type == "inventory_event_edit", AuditLog.entity_id.in_(blocked_events)))
        for snapshot in (AuditLog.before_json, AuditLog.after_json):
            for key in ("pool_id", "refund_pool_id", "from_pool_id", "to_pool_id"):
                pool = snapshot[key].as_string()
                stmt = stmt.where(or_(pool.is_(None), pool.in_(allowed)))
    if user.has(PERM_PAYROLL_READ):
        return stmt
    payroll_flows = select(Cashflow.flow_no).where(Cashflow.entry_source == "PAYROLL")
    return stmt.where(~AuditLog.entity_type.startswith("payroll_", autoescape=True),
                      ~and_(AuditLog.entity_type == "cashflow", AuditLog.entity_id.in_(payroll_flows)))


@router.get("/audit-logs", response_model=schemas.AuditLogListOut)
def list_audit_logs(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    entity_type: str | None = Query(default=None),
    entity_types: str | None = Query(default=None, description="配置项关联的对象类型，以逗号分隔"),
    option_set_codes: str | None = Query(default=None, description="配置项关联的选项词典编码，以逗号分隔"),
    option_field_scopes: str | None = Query(default=None, description="配置项关联的自定义选择字段作用域，以逗号分隔"),
    entity_id: str | None = Query(default=None),
    action: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
) -> schemas.AuditLogListOut:
    """按对象、动作、操作人、时间查询审计轨迹。"""
    stmt = _visible_audit(select(AuditLog).order_by(AuditLog.id.desc()), user)
    if entity_type:
        stmt = stmt.where(AuditLog.entity_type == entity_type)
    if entity_types is not None or option_set_codes is not None or option_field_scopes is not None:
        types = [value.strip() for value in (entity_types or "").split(",") if value.strip()]
        codes = [value.strip() for value in (option_set_codes or "").split(",") if value.strip()]
        scopes = [value.strip() for value in (option_field_scopes or "").split(",") if value.strip()]
        filters = []
        if types:
            filters.append(AuditLog.entity_type.in_(types))
        if codes:
            filters.append(and_(AuditLog.entity_type == "option_set", AuditLog.entity_id.in_(codes)))
        if scopes:
            snapshots = (AuditLog.before_json, AuditLog.after_json)
            choice_field = or_(*(and_(snapshot["is_custom"].as_string() == "true",
                                      snapshot["field_type"].as_string().in_(["SELECT", "MULTI_SELECT"]))
                                 for snapshot in snapshots))
            filters.append(and_(AuditLog.entity_type == "order_form_field",
                                or_(*(AuditLog.entity_id.startswith(f"{scope}.", autoescape=True) for scope in scopes)),
                                choice_field))
        stmt = stmt.where(or_(*filters) if filters else false())
    if entity_id is not None:
        stmt = stmt.where(AuditLog.entity_id == entity_id)
    if action:
        # 历史动作可能保留小写；优先精确匹配，同时保留旧调用方小写查询大写动作的行为。
        exact_exists = action != action.upper() and db.scalar(
            _visible_audit(select(AuditLog.id).where(AuditLog.action == action).limit(1), user)
        ) is not None
        stmt = stmt.where(AuditLog.action == (action if exact_exists else action.upper()))
    if actor:
        usernames = list(db.scalars(select(User.username).where(User.display_name == actor)))
        stmt = stmt.where(AuditLog.actor.in_(actor_names(db, [actor, *usernames])))
    if from_date:
        stmt = stmt.where(AuditLog.occurred_at >= datetime.combine(from_date, datetime.min.time()))
    if to_date:
        stmt = stmt.where(AuditLog.occurred_at <= datetime.combine(to_date, datetime.max.time()))
    total = db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())) or 0
    rows = db.scalars(stmt.order_by(AuditLog.id.desc()).limit(limit).offset(offset)).all()
    actor_labels = actor_display_names(db, [row.actor for row in rows if row.actor])
    return schemas.AuditLogListOut(
        items=[
            schemas.AuditLogOut(
                id=row.id,
                action=row.action,
                entity_type=row.entity_type,
                entity_id=row.entity_id,
                actor=row.actor,
                actor_display_name=actor_labels.get(row.actor, row.actor),
                before=row.before_json,
                after=row.after_json,
                reason=row.reason,
                request_id=row.request_id,
                occurred_at=row.occurred_at,
            )
            for row in rows
        ],
        total=total,
    )


@router.get("/audit-logs/stats", response_model=schemas.AuditEntityStatsOut)
def stats_audit_logs(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    entity_types: str = Query(default="", description="逗号分隔的 entity_type 清单"),
) -> schemas.AuditEntityStatsOut:
    """按 entity_type 汇总**真实**累计条数与最近一条改动。

    entity_types 走逗号分隔而非 FastAPI 重复参数：前端 axios 默认把数组序列化成
    `key[]=v`，与重复参数约定不兼容，逗号串更简单稳定。
    """
    wanted = [item.strip() for item in entity_types.split(",") if item.strip()]
    if not wanted:
        return schemas.AuditEntityStatsOut(items=[])
    grouped = (
        _visible_audit(select(AuditLog.entity_type.label("entity_type"), func.count().label("total_count"), func.max(AuditLog.id).label("last_id"))
        .where(AuditLog.entity_type.in_(set(wanted))), user)
        .group_by(AuditLog.entity_type)
        .subquery()
    )
    results = {
        row.entity_type: row
        for row in db.execute(
            select(grouped.c.entity_type, grouped.c.total_count, AuditLog.occurred_at, AuditLog.actor)
            .join(AuditLog, AuditLog.id == grouped.c.last_id)
        )
    }
    items: list[schemas.AuditEntityStatOut] = []
    for entity_type in wanted:
        row = results.get(entity_type)
        items.append(
            schemas.AuditEntityStatOut(
                entity_type=entity_type,
                count=int(row.total_count) if row else 0,
                last_at=row.occurred_at if row else None,
                last_actor=row.actor if row else None,
            )
        )
    return schemas.AuditEntityStatsOut(items=items)


@router.get("/audit-logs/actions", response_model=schemas.AuditActionListOut)
def list_actions(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
) -> schemas.AuditActionListOut:
    from app.domain.enums import AuditAction

    known = [action.value for action in AuditAction if user.has(PERM_PAYROLL_READ) or not action.value.startswith("PAYROLL_")]
    observed = db.scalars(_visible_audit(select(AuditLog.action).distinct().order_by(AuditLog.action), user)).all()
    return schemas.AuditActionListOut(items=[
        action for action in dict.fromkeys([*known, *observed])
        if action and action.upper() not in _RETIRED_ACTIONS
        and (user.has(PERM_PAYROLL_READ) or not action.upper().startswith("PAYROLL_"))
    ])


@router.get("/audit-logs/entity-types", response_model=schemas.AuditEntityTypeListOut)
def list_entity_types(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
) -> schemas.AuditEntityTypeListOut:
    observed = db.scalars(_visible_audit(select(AuditLog.entity_type).distinct().order_by(AuditLog.entity_type), user)).all()
    return schemas.AuditEntityTypeListOut(items=[value for value in observed if value])


@router.get("/audit-logs/actors", response_model=schemas.AuditActorListOut)
def list_actors(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
) -> schemas.AuditActorListOut:
    observed = [value for value in db.scalars(
        _visible_audit(select(AuditLog.actor).distinct().order_by(AuditLog.actor), user)
    ).all() if value]
    labels = actor_display_names(db, observed)
    return schemas.AuditActorListOut(items=[
        schemas.AuditActorOut(username=value, display_name=labels.get(value, value)) for value in observed
    ])


@router.get("/audit-logs/entity-ids", response_model=schemas.AuditEntityIdListOut)
def list_entity_ids(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    entity_type: str = Query(min_length=1, max_length=100),
    q: str = Query(default="", max_length=100),
) -> schemas.AuditEntityIdListOut:
    types = ["pool", "Pool"] if entity_type == "pool" else [entity_type]
    stmt = _visible_audit(select(AuditLog.entity_id).where(
        AuditLog.entity_type.in_(types), AuditLog.entity_id != ""
    ), user)
    if q.strip():
        stmt = stmt.where(AuditLog.entity_id.icontains(q.strip(), autoescape=True))
    values = db.scalars(stmt.distinct().order_by(AuditLog.entity_id).limit(50)).all()
    return schemas.AuditEntityIdListOut(items=list(values))


__all__ = ["router"]
