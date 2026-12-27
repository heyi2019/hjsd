"""为当前用户生成可见库存的超期提醒。"""
from __future__ import annotations

import re
from datetime import date, timedelta

from sqlalchemy import String, and_, cast, func, or_, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.time import now_second
from app.core.security import CurrentUser, PERM_INVENTORY_READ
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.shared.orders.amount_scope import complete_amount_scope
from app.shared.scope import owner_scope_filter
from app.workbench.notifications import service
from .schemas import NotificationOut
from ._writes import add_numbered_notifications, lock_recipient


def _cost_scope(db: Session, user: CurrentUser):
    """与库存台账一致，须能查看来源订单及其全部有效流水。"""
    owner = owner_scope_filter(Order.owner_id, user, db)
    amounts = complete_amount_scope(user)
    return amounts if owner is None else owner & amounts


def mask_inventory_costs(db: Session, user: CurrentUser | None, items: list[NotificationOut]) -> None:
    """只改本次响应。历史消息中的库存和单号必须仍能匹配同一笔可见订单。"""
    notices = [item for item in items if item.notification_type == service.INVENTORY_AGING and "成本" in item.message]
    if not notices:
        return
    numbers = {item.id: item.message.partition(" · ")[0].removeprefix("订单 ") for item in notices}
    allowed = set()
    if user is not None:
        rows = db.execute(select(Order.account_id, Order.order_no).where(
            Order.order_no.in_(set(numbers.values())), Order.account_id.is_not(None), _cost_scope(db, user),
        ))
        allowed = {(str(account_id), number) for account_id, number in rows}
    for item in notices:
        if (item.entity_id, numbers[item.id]) not in allowed:
            item.message = re.sub(r"成本[^·]*", "成本 — ", item.message).rstrip()


def sync_inventory_notifications_for_user(db: Session, user: CurrentUser) -> tuple[int, int]:
    """返回新增和更新的提醒数。已读间隔内不重发，已读正文保留原值。"""
    if not user.has(PERM_INVENTORY_READ):
        return 0, 0
    from app.business.inventory.reminders import inventory_aging_filter
    from app.business.inventory.stock_scope import inventory_ledger_query
    from app.shared.reminder_config import read_reminder_config

    # 与同用户同步/已读操作串行，同时允许通知插入时的外键 KEY SHARE，避免与编号锁死锁。
    lock_recipient(db, user.id)
    config = read_reminder_config(db)
    days = config["inventory_aging_days"]
    overrides = config["inventory_days_by_type"]
    if days is None and not overrides:
        return 0, 0
    previous = and_(
        Notification.recipient_user_id == user.id,
        Notification.notification_type == service.INVENTORY_AGING,
        Notification.entity_type == "account",
        Notification.entity_id == cast(Account.id, String),
        # 换单后库存 ID 不变，旧单已读间隔和未读消息都不能阻止现单提醒。
        func.starts_with(Notification.message, "订单 " + Order.order_no + " · "),
    )
    if interval := config["inventory_repeat_days"]:
        previous = and_(previous, or_(
            Notification.read_at.is_(None), Notification.read_at > now_second() - timedelta(days=interval),
        ))
    stmt = inventory_ledger_query(db, user).add_columns(_cost_scope(db, user))
    if config["inventory_owner_only"]:
        stmt = stmt.where(Order.owner_id == user.id)
    pairs = db.execute(stmt.add_columns(Notification).outerjoin_from(Account, Notification, previous).where(
        inventory_aging_filter(date.today(), days, overrides), Notification.read_at.is_(None),
    ).order_by(Account.id, Order.id))
    # 同一库存可能关联多条在途订单。新提醒只选首单，旧提醒只刷新原单。
    pending = {}
    updated = 0
    for account, order, show_cost, notice in pairs:
        threshold = overrides.get(order.order_type, days)
        key = str(account.id)
        game_type = account.game_type or (order.account_snapshot or {}).get("game_type") or "未设置游戏类型"
        cost = to_money(account.cost_amount) if show_cost else "—"
        message = f"订单 {order.order_no} · {game_type} · 成本 {cost} · 库存 {account.stock_no or key} 已超过 {threshold} 天"
        if notice is not None and not show_cost:
            # 无金额权限时只更新天数，不把当前成本写入消息，也不抹去原有快照。
            message = re.sub(r"已超过 [0-9]+ 天$", f"已超过 {threshold} 天", notice.message)
        if notice is None:
            pending.setdefault(key, message)
        elif notice.message != message:
            notice.message = message
            notice.updated_by = "system"
            updated += 1
    created = add_numbered_notifications(db, user_id=user.id, notification_type=service.INVENTORY_AGING,
                                         title="库存超期提醒", entity_type="account", records=list(pending.items()))
    return created, updated
