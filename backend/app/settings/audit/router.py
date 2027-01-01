"""audit.router：审计日志查询（BAS-05-03）。只读，且 details 不含敏感字段。"""
from __future__ import annotations

from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, false, func, or_, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import (
    PERM_AUDIT_READ,
    PERM_PAYROLL_READ,
    PERM_PAYROLL_READ_ALL,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.foundation import AuditLog
from app.settings.audit.visibility import audit_snapshot, visible_audit, visible_link_customers
from app.domain.trade_models.installment import Installment
from app.domain.users import User
from app.shared.orders.installment_amounts import display_period
from app.shared.user_identity import actor_display_names, actor_names
from app.settings.audit import schemas

router = APIRouter(tags=["audit"])
read_access = require_permissions(PERM_AUDIT_READ)


_RETIRED_ACTIONS = {
    "CONTACT_READ", "IMPORT_COMMIT", "IMPORT_LAND",
    "IMPORT_MAP", "IMPORT_MARK_UNLINKED", "IMPORT_REJECT",
    "IMPORT_ROLLBACK", "IMPORT_SKIP", "ORDER_LINK_CREATE",
    "ORDER_LINK_DELETE", "QUALITY_ISSUE_CLOSE", "QUALITY_ISSUE_CREATE",
    "QUALITY_ISSUE_UPDATE", "WECHAT_BIND", "WECHAT_UNBIND",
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


def _installment_periods(db: Session, rows) -> dict[int, int]:
    """只对本页可见的分期操作批量换算，保留原始审计键供查询。"""
    periods = {}
    for row in rows:
        if row.entity_type != "installment_operation_operators":
            continue
        parts = row.entity_id.split(":")
        # 旧 PAY:<计划行ID> 仅为历史汇总，不能把行 ID 当成期号。
        if len(parts) == 3 and parts[1] == "PAY":
            continue
        if len(parts) >= 3 and parts[1] in {"PAY", "EXTEND", "WAIVE"} and parts[2].isdecimal():
            periods[row.id] = (parts[0], int(parts[2]))
    if not periods:
        return {}
    numbers = {number for number, _ in periods.values()}
    down = dict(db.execute(select(Installment.inst_no, Installment.down_payment)
                           .where(Installment.inst_no.in_(numbers))).all())
    return {key: display_period(period, down[number]) for key, (number, period) in periods.items()
            if number in down}


@router.get("/audit-logs", response_model=schemas.AuditLogListOut)
def list_audit_logs(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
    entity_type: str | None = Query(default=None),
    entity_types: str | None = Query(default=None, description="配置项关联的对象类型，以逗号分隔"),
    option_set_codes: str | None = Query(default=None, description="配置项关联的选项词典编码，以逗号分隔"),
    option_field_scopes: str | None = Query(default=None, description="配置项关联的自定义选择字段作用域，以逗号分隔"),
    rescale_batch: str | None = Query(default=None, pattern="^[0-9a-f]{32}$"),
    entity_id: str | None = Query(default=None),
    action: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    from_date: date | None = Query(default=None, alias="from"),
    to_date: date | None = Query(default=None, alias="to"),
    limit: int = Query(default=200, ge=1, le=1000),
    offset: int = Query(default=0, ge=0),
) -> schemas.AuditLogListOut:
    """按对象、动作、操作人、时间查询审计轨迹。"""
    stmt = visible_audit(db, select(AuditLog).order_by(AuditLog.id.desc()), user)
    if rescale_batch:
        stmt = stmt.where(AuditLog.entity_type == "order", AuditLog.action == "PROFIT_ALLOCATION_SET",
                          AuditLog.after_json["rescale_batch"].as_string() == rescale_batch)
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
            visible_audit(db, select(AuditLog.id).where(AuditLog.action == action).limit(1), user)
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
    link_customers = visible_link_customers(db, user, rows)
    periods = _installment_periods(db, rows)
    return schemas.AuditLogListOut(
        items=[
            schemas.AuditLogOut(
                id=row.id,
                action=row.action,
                entity_type=row.entity_type,
                entity_id=row.entity_id,
                installment_display_period=periods.get(row.id),
                actor=row.actor,
                actor_display_name=actor_labels.get(row.actor, row.actor),
                before=audit_snapshot(user, row, row.before_json, link_customers),
                after=audit_snapshot(user, row, row.after_json, link_customers),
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
        visible_audit(db, select(AuditLog.entity_type.label("entity_type"), func.count().label("total_count"), func.max(AuditLog.id).label("last_id"))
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

    payroll = user.has(PERM_PAYROLL_READ) and user.has(PERM_PAYROLL_READ_ALL)
    known = [action.value for action in AuditAction]
    observed = db.scalars(visible_audit(db, select(AuditLog.action).distinct().order_by(AuditLog.action), user)).all()
    return schemas.AuditActionListOut(items=[
        action for action in dict.fromkeys([*known, *observed])
        if action and action.upper() not in _RETIRED_ACTIONS
        and (payroll or not action.upper().startswith("PAYROLL_"))
        and (user.can_view_order_allocation() or action.upper() not in {AuditAction.PROFIT_ALLOCATION_SET.value, AuditAction.ORDER_PROFIT_CHANGE.value})
    ])


@router.get("/audit-logs/entity-types", response_model=schemas.AuditEntityTypeListOut)
def list_entity_types(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
) -> schemas.AuditEntityTypeListOut:
    observed = db.scalars(visible_audit(db, select(AuditLog.entity_type).distinct().order_by(AuditLog.entity_type), user)).all()
    return schemas.AuditEntityTypeListOut(items=[value for value in observed if value])


@router.get("/audit-logs/actors", response_model=schemas.AuditActorListOut)
def list_actors(
    db: Annotated[Session, Depends(get_db)],
    user: CurrentUser = read_access,
) -> schemas.AuditActorListOut:
    observed = [value for value in db.scalars(
        visible_audit(db, select(AuditLog.actor).distinct().order_by(AuditLog.actor), user)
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
    stmt = visible_audit(db, select(AuditLog.entity_id).where(
        AuditLog.entity_type.in_(types), AuditLog.entity_id != ""
    ), user)
    if q.strip():
        stmt = stmt.where(AuditLog.entity_id.icontains(q.strip(), autoescape=True))
    values = db.scalars(stmt.distinct().order_by(AuditLog.entity_id).limit(50)).all()
    return schemas.AuditEntityIdListOut(items=list(values))


__all__ = ["router"]
