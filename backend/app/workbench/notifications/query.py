"""工作台消息分类、置顶排序和当前页组装。"""
from __future__ import annotations

from datetime import datetime
from typing import Any

from sqlalchemy import and_, case, false, func, or_, select
from sqlalchemy.orm import Session, load_only

from app.business.profit_allocation.ledger_status import matching_allocation_orders
from app.business.profit_allocation.notifications import PROFIT_ALLOCATED, PROFIT_PENDING, PROFIT_REMOVED
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.notifications import Notification
from app.domain.options import OptionSet
from app.shared.options.fixed_option_codes import REMINDER_CODE
from app.domain.trade_models.order import Order
from app.shared.scope import order_scope_filter
from app.shared.notification_rules import apply_template, show_read
from app.shared.reminder_config import parse_reminder_config, read_reminder_config
from .inventory import mask_inventory_costs
from .preferences import DELETE, PIN, UNPIN, personal_state, not_deleted
from .pagination import InboxCursor, older_than, page_rows
from .schemas import NotificationOut, TodoCounts
from .service import (
    CATEGORY_TYPES, OVERVIEW_CATEGORIES, RESTRICTED_TYPES, INSTALLMENT_MISSED, INSTALLMENT_FOLLOWUP,
    DEPOSIT_OUTSTANDING, INSTALLMENT_DUE, INSTALLMENT_OVERDUE, INVENTORY_AGING, inbox_message,
)
from .tasks import describe_tasks, pending_tasks
from .visibility import can_receive_profit, visibility_filter


def _notification_query(recipient_user_id: int, *, category: str):
    stmt = select(Notification).where(Notification.recipient_user_id == recipient_user_id)
    kinds = CATEGORY_TYPES.get(category)
    return stmt.where(Notification.notification_type.in_(kinds)) if kinds else stmt


def read_position(session: Session, *, user: CurrentUser, category: str, notification_id: int) -> tuple[datetime | None, int | None]:
    base = _notification_query(user.id, category=category).where(not_deleted(user.id), visibility_filter(session, user, category=category))
    item = session.scalar(base.where(Notification.id == notification_id))
    if item is None or item.read_at is None:
        return None, None
    older = older_than(item.created_at, item.id)
    next_id = session.scalar(base.with_only_columns(Notification.id).where(Notification.read_at.is_not(None), older).order_by(Notification.created_at.desc(), Notification.id.desc()).limit(1))
    return item.read_at, next_id


def _overview_context(session, recipient_user_id, kinds_filter=RESTRICTED_TYPES):
    # 与配置一次读取。只取当前接收人已有的受限类型，不读取正文、不跨请求缓存。
    kinds = select(func.array_agg(Notification.notification_type.distinct()).label("kinds")).where(
        Notification.recipient_user_id == recipient_user_id,
        Notification.notification_type.in_(kinds_filter),
    ).subquery()
    row, present = session.execute(select(OptionSet, kinds.c.kinds).options(load_only(OptionSet.options)).select_from(kinds).outerjoin(
        OptionSet, OptionSet.code == REMINDER_CODE,
    )).first()
    return parse_reminder_config(row), set(present or ())


def _pending_numbers(session, recipient_user_id, user, config, allocation_by_number):
    if user is not None and not (can_receive_profit(user) and user.can_view_order_allocation()):
        return []
    reminders = select(Notification.entity_id).where(
        Notification.recipient_user_id == recipient_user_id,
        Notification.notification_type == PROFIT_PENDING, Notification.entity_type == "order",
    )
    candidates = select(Order).where(Order.order_no.in_(reminders))
    if user is not None:
        scope = order_scope_filter(user, session)
        if scope is not None:
            candidates = candidates.where(scope)
    # 台账判定已按有效归期应用分润起算日，不再嵌套一遍订单和归期查询。
    pending = matching_allocation_orders(session, candidates, "pending", reminder_config=config,
                                         allocation_by_number=allocation_by_number)
    return [order.order_no for order in pending]


def _latest_phases(session: Session, base, config: dict[str, Any], user=None, *, todo=False, recipient_user_id: int, allocation_by_number, present, manual):
    categories = {
        "profit_pending": (PROFIT_PENDING,),
        "profit_allocated": (),
        "profit_removed": (PROFIT_REMOVED,),
        "proof": ("PROOF_NOTIFY",),
        "inventory": (INVENTORY_AGING,),
        "overdue": (INSTALLMENT_OVERDUE,), "missed": (INSTALLMENT_MISSED,),
        "due": (INSTALLMENT_DUE,), "followup": (INSTALLMENT_FOLLOWUP,),
        "deposit": (DEPOSIT_OUTSTANDING,),
    }
    if todo:
        if user is None:
            raise Validation("待办查询需要当前用户")
        # 只为本次可展示的待办类型构造权限和业务查询，办理历史仍在消息分类内。
        categories = {
            group: types for group, types in categories.items()
            if group in {"profit_pending", "followup", "missed", "deposit", "proof"}
            and not present.isdisjoint(types) and config[f"{group}_latest_visible"]
        }
        present = {kind for types in categories.values() for kind in types}
    ordinary_pins = []
    for group, types in categories.items():
        if not config[f"{group}_latest_visible"]:
            base = base.where(Notification.notification_type.notin_(types))
        elif config[f"{group}_latest_pinned"]:
            ordinary_pins.extend(kind for kind in types if kind != PROFIT_PENDING)

    pending_numbers = []
    if PROFIT_PENDING in present and config["profit_pending_latest_visible"]:
        pending_numbers = _pending_numbers(session, recipient_user_id, user, config, allocation_by_number)

    if todo:
        if not pending_numbers:
            present.discard(PROFIT_PENDING)
        if not present:
            return None, None
        base = pending_tasks(session, user, base, pending_numbers, present, config=config)
        pending = Notification.notification_type == PROFIT_PENDING if config["profit_pending_latest_pinned"] else false()
        pinned = Notification.notification_type.in_(ordinary_pins)
        return base, case((or_(pending, pinned), 1), else_=2)

    pending_pin = None
    if pending_numbers and config["profit_pending_latest_pinned"]:
        # 再售时每个订单只置顶最新一条，外层列表仍按当前权限过滤。
        latest_ids = select(func.max(Notification.id)).where(
            Notification.recipient_user_id == recipient_user_id,
            Notification.notification_type == PROFIT_PENDING, Notification.entity_type == "order",
            Notification.entity_id.in_(pending_numbers), not_deleted(recipient_user_id),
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
    # 手动置顶单独排序。默认置顶随业务和后台设置生效。
    categories["profit_modified"] = ()
    hidden = []
    for group, types in categories.items():
        condition = allocated if group == "profit_allocated" else modified if group == "profit_modified" else Notification.notification_type.in_(types)
        if not show_read(config, group):
            hidden.append(condition)
        elif group == "profit_pending":
            hidden.append(and_(condition, Notification.entity_id.notin_(pending_numbers)))
    if hidden:
        base = base.where(or_(Notification.read_at.is_(None), manual, ~or_(*hidden)))
    pending = pending_pin if pending_pin is not None else false()
    return base, case((or_(pending, pinned), 1), else_=2)


TODO_TYPES = {
    "sale": (PROFIT_PENDING,),
    "contract": (INSTALLMENT_MISSED, INSTALLMENT_FOLLOWUP),
    "funds": (DEPOSIT_OUTSTANDING, "PROOF_NOTIFY"),
}


def todo_counts(session: Session, user: CurrentUser) -> TodoCounts:
    """与列表共用可见性、完成状态和去重条件，只聚合类型，不读取正文和明细。"""
    types = tuple(kind for kinds in TODO_TYPES.values() for kind in kinds)
    config, present = _overview_context(session, user.id, types)
    if not present:
        return TodoCounts()
    base, _ = _latest_phases(session, _notification_query(user.id, category="todo"), config, user,
                             todo=True, recipient_user_id=user.id, allocation_by_number={},
                             present=present, manual=false())
    if base is None:
        return TodoCounts()
    kind = Notification.notification_type
    # 删除后不再接受个人操作，计数只排除删除记录，省去置顶顺序的排序和去重。
    stmt = (base.where(not_deleted(user.id))
            .with_only_columns(kind, func.count()).group_by(kind))
    counts = dict(session.execute(stmt).all())
    return TodoCounts(**{group: sum(counts.get(k, 0) for k in kinds) for group, kinds in TODO_TYPES.items()})


def inbox_page(session: Session, *, recipient_user_id: int, category: str, cursor: str | None, limit: int, user: CurrentUser | None = None, todo_group: str | None = None) -> tuple[list[NotificationOut], str | None]:
    """按分页开始时的已读状态排序，期间状态变化不造成漏项或重复。"""
    if todo_group is not None and (category != "todo" or todo_group not in TODO_TYPES):
        raise Validation("待办分类无效")
    cursor_key = f"todo:{todo_group}" if todo_group else category
    position = InboxCursor.parse(cursor_key, cursor)
    overview = category in OVERVIEW_CATEGORIES
    base = _notification_query(recipient_user_id, category=category)
    config, present = _overview_context(session, recipient_user_id) if overview else (read_reminder_config(session), None)
    if todo_group:
        present = present.intersection(TODO_TYPES[todo_group])
    if user is not None and category != "todo":
        base = base.where(visibility_filter(session, user, config=config, category=category, present=present))
    allocation_by_number = {}
    state = personal_state(recipient_user_id)
    manual = state.c.action == PIN
    if overview:
        base, priority = _latest_phases(session, base, config, user, todo=category == "todo",
                                      recipient_user_id=recipient_user_id, allocation_by_number=allocation_by_number, present=present, manual=manual)
        if base is None:
            return [], None
        priority = case((state.c.action == UNPIN, 2), else_=priority)
        if category == "todo":
            # 手工置顶仍最优先。失约与已到提醒时间的跟进共用紧急组。
            priority = case((Notification.notification_type.in_(TODO_TYPES["contract"]), 0), else_=priority)
    else:
        unread = or_(Notification.read_at.is_(None), Notification.read_at > position.snapshot)
        priority = case((unread, 0), else_=1)
    base = base.outerjoin(state, state.c.notice == Notification.id).where(state.c.action.is_distinct_from(DELETE))
    rows = page_rows(session, base, case((manual, -1), else_=priority), position, limit, overview=overview,
                     personal=case((manual, state.c.sequence), else_=0))
    items = [NotificationOut.model_validate(item).model_copy(update={
        "is_pinned": group in ("personal", "pinned") or (category != "todo" and group == "pending"), "message": inbox_message(item),
    }) for group, item, _ in rows[:limit]]
    if user is not None and items:
        describe_tasks(session, user, items, todo=category == "todo", allocation_by_number=allocation_by_number)
    elif items:
        mask_inventory_costs(items, set())
    for (group, _, _), item in zip(rows, items):
        apply_template(item, config)
        if group == "personal":
            item.hide_after_read = False
        elif item.notification_type == PROFIT_PENDING and item.completed_label:
            item.hide_after_read = True
    next_cursor = position.encode(cursor_key, *rows[limit - 1]) if len(rows) > limit else None
    return items, next_cursor
