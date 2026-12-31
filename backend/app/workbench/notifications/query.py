"""工作台消息分类、置顶排序和当前页组装。"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import and_, false, func, or_, select
from sqlalchemy.orm import Session

from app.business.profit_allocation.ledger_status import matching_allocation_orders
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, PROFIT_REMOVED
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.trade_models.order import Order
from app.shared.reminder_config import read_reminder_config
from .inventory import mask_inventory_costs
from .pagination import InboxCursor, older_than, page_rows
from .schemas import NotificationOut
from .service import (
    CATEGORY_TYPES, OVERVIEW_CATEGORIES, INSTALLMENT_MISSED, INSTALLMENT_FOLLOWUP,
    DEPOSIT_OUTSTANDING, INSTALLMENT_DUE, INSTALLMENT_OVERDUE, INVENTORY_AGING, inbox_message,
)
from .tasks import describe_tasks, pending_tasks
from .visibility import visibility_filter


def _notification_query(recipient_user_id: int, *, category: str):
    stmt = select(Notification).where(Notification.recipient_user_id == recipient_user_id)
    kinds = CATEGORY_TYPES.get(category)
    return stmt.where(Notification.notification_type.in_(kinds)) if kinds else stmt


def read_position(session: Session, *, user: CurrentUser, category: str, notification_id: int) -> tuple[datetime | None, int | None]:
    base = _notification_query(user.id, category=category).where(visibility_filter(session, user))
    item = session.scalar(base.where(Notification.id == notification_id))
    if item is None or item.read_at is None:
        return None, None
    older = older_than(item.created_at, item.id)
    next_id = session.scalar(base.with_only_columns(Notification.id).where(Notification.read_at.is_not(None), older).order_by(Notification.created_at.desc(), Notification.id.desc()).limit(1))
    return item.read_at, next_id


def _latest_phases(session: Session, base, config: dict[str, Any], user=None, *, todo=False):
    categories = {
        "profit_pending": (PROFIT_PENDING,),
        "profit_allocated": (),
        "profit_modified": (PROFIT_REMOVED,),
        "inventory": (INVENTORY_AGING,),
        "overdue": (INSTALLMENT_OVERDUE, INSTALLMENT_MISSED),
        "due": (INSTALLMENT_DUE, INSTALLMENT_FOLLOWUP),
        "deposit": (DEPOSIT_OUTSTANDING,),
    }
    ordinary_pins = []
    for group, types in categories.items():
        if not config[f"{group}_latest_visible"]:
            base = base.where(Notification.notification_type.notin_(types))
        elif config[f"{group}_latest_pinned"]:
            ordinary_pins.extend(kind for kind in types if kind != PROFIT_PENDING)

    if todo:
        if user is None:
            raise Validation("待办查询需要当前用户")
        base = pending_tasks(session, user, base, config)
        pending = Notification.notification_type == PROFIT_PENDING if config["profit_pending_latest_pinned"] else false()
        pinned = Notification.notification_type.in_(ordinary_pins)
        return base, {"pending": pending, "pinned": pinned, "unread": and_(~pending, ~pinned)}

    pending_pin = None
    if config["profit_pending_latest_visible"] and config["profit_pending_latest_pinned"]:
        reminders = base.where(Notification.notification_type == PROFIT_PENDING, Notification.entity_type == "order")
        candidates = select(Order).where(Order.order_no.in_(reminders.with_only_columns(Notification.entity_id)))
        pending = matching_allocation_orders(session, candidates, "pending", reminder_config=config)
        # 再售可能给同一人创建多条提醒，同一订单只把最新的一条作为待办置顶。
        if pending:
            latest_ids = reminders.where(Notification.entity_id.in_([order.order_no for order in pending])).with_only_columns(
                func.max(Notification.id)
            ).group_by(Notification.entity_id).correlate(None)
            pending_pin = Notification.id.in_(latest_ids)

    allocated = and_(Notification.notification_type == PROFIT_ALLOCATED, Notification.title != "订单分润已修改")
    modified = and_(Notification.notification_type == PROFIT_ALLOCATED, Notification.title == "订单分润已修改")
    for group, condition in (("profit_allocated", allocated), ("profit_modified", modified)):
        if not config[f"{group}_latest_visible"]:
            base = base.where(~condition)
    pinned = or_(Notification.notification_type.in_(ordinary_pins),
                 allocated if config["profit_allocated_latest_pinned"] else false(),
                 modified if config["profit_modified_latest_pinned"] else false())
    # 最新按置顶、通知时间排序，阅读状态不影响位置。
    pending = pending_pin if pending_pin is not None else false()
    return base, {"pending": pending, "pinned": and_(~pending, pinned), "unread": and_(~pending, ~pinned)}


def inbox_page(session: Session, *, recipient_user_id: int, category: str, cursor: str | None, limit: int, user: CurrentUser | None = None) -> tuple[list[NotificationOut], str | None]:
    """按分页开始时的已读状态排序，期间状态变化不造成漏项或重复。"""
    position = InboxCursor.parse(category, cursor)
    overview = category in OVERVIEW_CATEGORIES
    base = _notification_query(recipient_user_id, category=category)
    config = read_reminder_config(session) if overview else None
    if user is not None:
        base = base.where(visibility_filter(session, user, config=config))
    if config is not None:
        base, phases = _latest_phases(session, base, config, user, todo=category == "todo")
    else:
        phases = {"unread": or_(Notification.read_at.is_(None), Notification.read_at > position.snapshot),
                  "read": Notification.read_at <= position.snapshot}
    rows = page_rows(session, base, phases, position, limit,
                     combined=overview and user is not None and not cursor)
    items = [NotificationOut.model_validate(item).model_copy(update={
        "is_pinned": group in ("pending", "pinned"), "message": inbox_message(item),
    }) for group, item in rows[:limit]]
    if user is not None and items:
        describe_tasks(session, user, items, todo=category == "todo")
    mask_inventory_costs(session, user, items)
    next_cursor = position.encode(category, *rows[limit - 1]) if len(rows) > limit else None
    return items, next_cursor
