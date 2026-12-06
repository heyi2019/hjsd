"""notifications.triggers：业务动作 → 用户通知的编排（SYS-01-04）。

利润分配配置提醒两段式：
  ① 售出完成 → 通知本次 SELL 事件执行人「去配置分润」（PROFIT_PENDING，待办提醒）；
  ② 分润配置保存完成 → 通知利润接收人「分润已配置」（PROFIT_ALLOCATED，结果通知）。

售出事件每次生成新的提醒；其他重复触发按
recipient + type + entity 去重。本模块只做「谁该收到什么」的映射，不承载业务事实。
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import OrderStatus
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.users import User
from app.domain.notifications import Notification
from app.shared.user_identity import user_id_for_actor
from app.shared.reminder_config import read_reminder_config
from app.shared.profit_allocation import order_allocation_block_reason

from . import service as notification_service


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
    recipients = sorted(_valid_user_ids(session, candidates))
    if recipients:
        notification_service.create_notifications(
            session, recipient_user_ids=recipients, notification_type=notification_service.PROFIT_PENDING,
            title="订单分润待配置", message=notification_service.PENDING_MESSAGE.format(order_no=order.order_no),
            entity_type="order", entity_id=order.order_no, actor=actor,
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
    if order_allocation_block_reason(session, order) or not read_reminder_config(session)[switch]:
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
    if recipient_ids and not new_revision:
        existing = set(session.scalars(select(Notification.recipient_user_id).where(
            Notification.recipient_user_id.in_(recipient_ids),
            Notification.notification_type == notification_service.PROFIT_ALLOCATED,
            Notification.entity_type == "order", Notification.entity_id == order.order_no,
        )))
        recipient_ids -= existing
    if recipient_ids:
        notification_service.create_notifications(
            session,
            recipient_user_ids=sorted(recipient_ids),
            notification_type=notification_service.PROFIT_ALLOCATED,
            title="订单分润已修改" if previous_recipients is not None else "订单分润已配置",
            message=(f"{order.order_no} 分润已修改，查看最新分润明细。" if previous_recipients is not None
                     else notification_service.ALLOCATED_MESSAGE.format(order_no=order.order_no)),
            entity_type="order",
            entity_id=order.order_no,
            actor=actor,
        )
    if removed:
        notification_service.create_notifications(
            session, recipient_user_ids=sorted(removed), notification_type=notification_service.PROFIT_REMOVED,
            title="订单分润已修改", message=f"{order.order_no} 分润已修改，你在此单的分润份额已取消。",
            entity_type="order", entity_id=order.order_no, actor=actor,
        )
    return len(recipient_ids) + len(removed)


__all__ = [
    "notify_profit_recipients",
    "notify_seller_to_allocate",
]
