"""为当前用户生成可见库存的超期提醒。"""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import String, cast, exists, or_, select
from sqlalchemy.orm import Session

from app.core.money import to_money
from app.core.time import now_second
from app.core.security import CurrentUser, PERM_FINANCE_READ, PERM_ORDER_CREATE
from app.domain.notifications import Notification
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order
from app.workbench.notifications import service
from ._writes import add_numbered_notifications, lock_recipient


def sync_inventory_notifications_for_user(db: Session, user: CurrentUser) -> int:
    """为当前用户可见的超期库存生成提醒，未读或仍在已读间隔内时不重发。"""
    if not user.has_any((PERM_ORDER_CREATE, PERM_FINANCE_READ)):
        return 0
    from app.business.inventory.inventory import inventory_aging_filter, inventory_ledger_query
    from app.shared.reminder_config import read_reminder_config

    # 与同用户同步/已读操作串行，同时允许通知插入时的外键 KEY SHARE，避免与编号锁死锁。
    lock_recipient(db, user.id)
    config = read_reminder_config(db)
    days = config["inventory_aging_days"]
    overrides = config["inventory_days_by_type"]
    if days is None and not overrides:
        return 0
    previous = select(Notification.id).where(
        Notification.recipient_user_id == user.id,
        Notification.notification_type == service.INVENTORY_AGING,
        Notification.entity_type == "account",
        Notification.entity_id == cast(Account.id, String),
    )
    if interval := config["inventory_repeat_days"]:
        previous = previous.where(or_(
            Notification.read_at.is_(None), Notification.read_at > now_second() - timedelta(days=interval),
        ))
    stmt = inventory_ledger_query(db, user)
    if config["inventory_owner_only"]:
        stmt = stmt.where(Order.owner_id == user.id)
    pairs = db.execute(stmt.where(
        inventory_aging_filter(date.today(), days, overrides), ~exists(previous),
    ).order_by(Account.id, Order.id)).all()
    # 同一库存可能关联多条在途订单；仍按库存账号只生成一条。
    pending = {}
    for account, order in pairs:
        pending.setdefault(account.id, (account, order))
    records = []
    for account, order in pending.values():
        threshold = overrides.get(order.order_type, days)
        key = str(account.id)
        game_type = account.game_type or (order.account_snapshot or {}).get("game_type") or "未设置游戏类型"
        records.append((key, f"订单 {order.order_no} · {game_type} · 成本 {to_money(account.cost_amount)} · 库存 {account.stock_no or key} 已超过 {threshold} 天"))
    return add_numbered_notifications(db, user_id=user.id, notification_type=service.INVENTORY_AGING,
                                      title="库存超期提醒", entity_type="account", records=records)
