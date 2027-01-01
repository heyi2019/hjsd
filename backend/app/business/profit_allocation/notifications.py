"""售出后通知执行人配置分润，分润保存后通知获得或失去份额的人员。

每次实际售出独立提醒。重复保存相同分润不重发，修改分润按新版本通知。
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import OrderStatus
from app.domain.notifications import Notification
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User
from app.shared.notification_rules import audience_modes, recipients as filter_recipients, rule_for
from app.shared.notification_writes import create_notifications
from app.shared.orders.profit_allocation import order_allocation_block_reason
from app.shared.reminder_config import read_reminder_config
from app.shared.user_identity import user_id_for_actor

PROFIT_PENDING = "PROFIT_PENDING"
PROFIT_ALLOCATED = "PROFIT_ALLOCATED"
PROFIT_REMOVED = "PROFIT_REMOVED"

PENDING_MESSAGE = "你经手的 {order_no} 已售出，分润待配置。"
ALLOCATED_MESSAGE = "{order_no} 分润已配置，查看你的分润明细。"


def _valid_user_ids(session: Session, candidates: set[int]) -> set[int]:
    """过滤出真实在册用户，避免历史脏 id 让通知落空或触发外键问题。"""
    if not candidates:
        return set()
    return set(session.scalars(select(User.id).where(User.id.in_(candidates))).all())


def notify_seller_to_allocate(
    session: Session, order: Order, event: OrderEvent, *, actor: str
) -> int:
    """段①：售出闭环后提醒本次 SELL 执行人去配置分润，返回新建条数。

    收件人优先取事件上的多操作人 `operator_user_ids`（前端售出表单的「操作人」），
    为空时回退到事件登记人 actor 对应的用户 id。
    """
    config = read_reminder_config(session)
    # 记录提醒并在查询时按起算日期过滤，日期调整后才能恢复对应待办。
    if order.status != OrderStatus.COMPLETED.value or not config["profit_pending_enabled"]:
        return 0
    candidates = {
        int(uid)
        for uid in (event.operator_user_ids or [])
        if isinstance(uid, int) and not isinstance(uid, bool) and uid > 0
    }
    if not candidates:
        actor_id = user_id_for_actor(session, actor)
        if actor_id is not None:
            candidates.add(int(actor_id))
    rule = rule_for(config, "profit_pending")
    modes = audience_modes(rule)
    selected = set(candidates) if "default" in modes else set()
    if "owner" in modes and order.owner_id:
        selected.add(order.owner_id)
    if "users" in modes or "roles" in modes:
        selected.update(filter_recipients(session, {**rule, "audience": [m for m in modes if m in ("roles", "users")]}, candidates))
    recipients = sorted(_valid_user_ids(session, selected))
    if recipients:
        message = PENDING_MESSAGE.format(order_no=order.order_no)
        create_notifications(
            session, notification_type=PROFIT_PENDING, title="订单分润待配置", entity_type="order",
            deliveries=[(uid, order.order_no, message) for uid in recipients], actor=actor,
        )
    return len(recipients)


def notify_profit_recipients(
    session: Session, order: Order, *, actor: str, new_revision: bool = False,
    previous_recipients: set[int] | None = None,
) -> int:
    """段②：分润配置保存后通知利润接收人（排除公司归属），返回新建条数。

    普通订单售出完成或分期结束后，保存分润时发送。
    """
    switch = "profit_modified_enabled" if previous_recipients is not None else "profit_allocated_enabled"
    config = read_reminder_config(session)
    if order_allocation_block_reason(session, order) or not (config[switch] or (previous_recipients and config["profit_removed_enabled"])):
        return 0
    rows = session.scalars(
        select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order.id)
    ).all()
    recipient_ids = {
        row.user_id for row in rows
        if row.user_id is not None and (row.allocation_type or "").upper() != "COMPANY"
        and (row.allocation_rate != 0 or row.allocation_amount != 0)
    }
    removed = (previous_recipients or set()) - recipient_ids
    recipient_ids = filter_recipients(session, rule_for(config, switch.removesuffix("_enabled")), recipient_ids) if config[switch] else set()
    removed = filter_recipients(session, rule_for(config, "profit_removed"), removed) if config["profit_removed_enabled"] else set()
    if recipient_ids and not new_revision:
        existing = set(session.scalars(select(Notification.recipient_user_id).where(
            Notification.recipient_user_id.in_(recipient_ids),
            Notification.notification_type == PROFIT_ALLOCATED,
            Notification.entity_type == "order", Notification.entity_id == order.order_no,
        )))
        recipient_ids -= existing
    if recipient_ids:
        modified = previous_recipients is not None
        message = (f"{order.order_no} 分润已修改，查看最新分润明细。" if modified
                   else ALLOCATED_MESSAGE.format(order_no=order.order_no))
        create_notifications(
            session, notification_type=PROFIT_ALLOCATED, entity_type="order",
            title="订单分润已修改" if modified else "订单分润已配置",
            deliveries=[(uid, order.order_no, message) for uid in sorted(recipient_ids)], actor=actor,
        )
    if removed:
        message = f"{order.order_no} 分润已修改，你在此单的分润份额已取消。"
        create_notifications(
            session, notification_type=PROFIT_REMOVED, title="订单分润已修改", entity_type="order",
            deliveries=[(uid, order.order_no, message) for uid in sorted(removed)], actor=actor,
        )
    return len(recipient_ids) + len(removed)
