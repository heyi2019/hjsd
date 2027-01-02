"""SYS-01-04 系统通知接口。"""
from __future__ import annotations

from typing import get_args

from fastapi import APIRouter, Depends, Query
from sqlalchemy.orm import Session
from sqlalchemy import select

from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING
from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import (
    CurrentUser,
    PERM_NOTIFICATION_READ, PERM_NOTIFICATION_PROFIT,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.notifications import Notification
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.shared.scope import order_scope_filter
from app.shared.user_identity import actor_display_names
from app.workbench.notifications.profit_details import profit_details_for_notifications
from app.workbench.notifications import query, schemas, service
from . import preferences
from .visibility import visibility_filter
from app.workbench.notifications._writes import ReminderSync
from app.workbench.notifications.automation import repeat_pending_allocations, resolve_completed_reminders
from app.workbench.notifications.deposits import refresh_unread_deposit_amounts, sync_deposit_notifications_for_user
from app.workbench.notifications.inventory import sync_inventory_notifications_for_user
from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user

router = APIRouter(tags=["SYS-01-04 系统通知"])


@router.post("/notifications/sync-reminders")
def sync_reminders(
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ),
) -> dict[str, int]:
    sync = ReminderSync()
    created, inventory_updated = sync_inventory_notifications_for_user(db, user, sync=sync)
    installment_created, resolved, updated = sync_overdue_installment_notifications_for_user(db, user, sync=sync)
    updated += inventory_updated
    created += installment_created
    created += sync_deposit_notifications_for_user(db, user, sync=sync)
    created += repeat_pending_allocations(db, user, sync)
    resolved += resolve_completed_reminders(db, user, sync=sync)
    updated += refresh_unread_deposit_amounts(db, user)
    return {"created": created, **({"resolved": resolved} if resolved else {}), **({"updated": updated} if updated else {})}

@router.get("/notifications/pending-order", response_model=schemas.PendingProfitOrderOut, response_model_exclude_unset=True)
def pending_profit_order(
    notification_id: int | None = Query(default=None, ge=1),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ, PERM_NOTIFICATION_PROFIT),
) -> schemas.PendingProfitOrderOut:
    if not user.can_view_order_allocation():
        raise PermissionDenied("当前角色无权查看订单分润")
    candidates = select(Notification).where(
        Notification.recipient_user_id == user.id,
        Notification.notification_type == PROFIT_PENDING,
        Notification.entity_type == "order",
        visibility_filter(db, user), preferences.not_deleted(user.id),
    )
    if notification_id is not None:
        candidates = candidates.where(Notification.id == notification_id)
    else:
        candidates = candidates.where(Notification.read_at.is_(None)).order_by(Notification.id.desc()).limit(1)
    item = db.scalar(candidates)
    if item is None:
        return schemas.PendingProfitOrderOut(order_no=None, order_id=None)
    stmt = select(Order.id).where(Order.order_no == item.entity_id)
    scope = order_scope_filter(user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return schemas.PendingProfitOrderOut(order_no=item.entity_id, order_id=db.scalar(stmt), notification_id=item.id)


@router.get("/notifications/profit-details", response_model=list[schemas.ProfitNotificationDetailOut])
def profit_notification_details(
    ids: list[int] = Query(..., max_length=10),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ, PERM_NOTIFICATION_PROFIT),
) -> list[schemas.ProfitNotificationDetailOut]:
    # 个人分润通知保留，未获订单分润查看权限时不返回整单的成本或利润。
    if not user.can_view_order_allocation():
        return []
    notifications = db.scalars(select(Notification).where(
        Notification.id.in_(ids), Notification.recipient_user_id == user.id, preferences.not_deleted(user.id),
        Notification.notification_type.in_([PROFIT_ALLOCATED, PROFIT_PENDING]), Notification.entity_type == "order",
    )).all()
    return profit_details_for_notifications(db, notifications, user)


@router.get("/notifications/todo-counts", response_model=schemas.TodoCounts)
def notification_todo_counts(
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ),
) -> schemas.TodoCounts:
    return query.todo_counts(db, user)


@router.get("/notifications/inbox", response_model=schemas.NotificationInboxOut)
def notification_inbox(
    todo_group: str | None = Query(default=None, pattern="^(sale|contract|funds)$"),
    category: str = Query(default="latest", pattern="^(" + "|".join(get_args(schemas.NotificationCategory)) + ")$"),
    cursor: str | None = Query(default=None, max_length=1024),
    limit: int = Query(default=10, ge=1, le=50),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ),
) -> schemas.NotificationInboxOut:
    items, next_cursor = query.inbox_page(db, recipient_user_id=user.id, category=category, cursor=cursor, limit=limit, user=user, todo_group=todo_group)
    creators = actor_display_names(db, [item.created_by for item in items if item.created_by])
    return schemas.NotificationInboxOut(items=[
        item.model_copy(update={
            "creator_display_name": creators.get(item.created_by, item.created_by),
        }) for item in items
    ], next_cursor=next_cursor)


@router.post("/notifications/read", response_model=schemas.NotificationReadOut)
def mark_notifications_read(
    payload: schemas.NotificationReadRequest,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ),
) -> schemas.NotificationReadOut:
    # 同一接收人的并发已读操作按事务排序，保证返回的位置包含先提交的消息。
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    ids = service.mark_read_batch(
        db, payload.ids, recipient_user_id=user.id, actor=user.username,
        visibility=visibility_filter(db, user) & preferences.not_deleted(user.id),
    )
    read_at, next_read_id = (None, None)
    if len(ids) == 1 and payload.category in service.CATEGORY_TYPES:
        read_at, next_read_id = query.read_position(db, user=user, category=payload.category, notification_id=ids[0])
    return schemas.NotificationReadOut(read_ids=ids, read_at=read_at, next_read_id=next_read_id)


__all__ = ["router"]


@router.post("/notifications/manage", response_model=schemas.NotificationManageOut)
def manage_notifications(payload: schemas.NotificationManageRequest, db: Session = Depends(get_db),
                         user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ)):
    return preferences.manage(db, user, payload.ids, payload.action)


@router.get("/notifications/revision", response_model=schemas.NotificationRevisionOut)
def inbox_revision(db: Session = Depends(get_db), user: CurrentUser = require_permissions(PERM_NOTIFICATION_READ)):
    return {"revision": preferences.revision(db, user.id)}
