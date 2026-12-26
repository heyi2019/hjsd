"""工作台提醒类型、历史通知文案与已读状态。"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.business.profit_allocation.notifications import (
    ALLOCATED_MESSAGE, PENDING_MESSAGE, PROFIT_ALLOCATED, PROFIT_PENDING,
)
from app.domain.notifications import Notification

INVENTORY_AGING = "INVENTORY_AGING"
DEPOSIT_OUTSTANDING = "DEPOSIT_OUTSTANDING"
INSTALLMENT_MISSED = "INSTALLMENT_MISSED"
INSTALLMENT_FOLLOWUP = "INSTALLMENT_FOLLOWUP"
INSTALLMENT_DUE = "INSTALLMENT_DUE"
INSTALLMENT_OVERDUE = "INSTALLMENT_OVERDUE"


_LEGACY_PROFIT_MESSAGES = {
    PROFIT_PENDING: ("订单 {order_no} 已售出完成，请前往配置分润。", PENDING_MESSAGE),
    PROFIT_ALLOCATED: ("订单 {order_no} 分润配置已保存，请到收益明细查看。", ALLOCATED_MESSAGE),
}


def inbox_message(item: Notification) -> str:
    templates = _LEGACY_PROFIT_MESSAGES.get(item.notification_type)
    if templates and item.entity_type == "order":
        previous, current = templates
        if item.message == previous.format(order_no=item.entity_id):
            return current.format(order_no=item.entity_id)
    return item.message


def mark_read_batch(
    session: Session,
    notification_ids: list[int],
    *,
    recipient_user_id: int,
    actor: str,
) -> list[int]:
    ids = list(session.scalars(select(Notification.id).where(
        Notification.id.in_(notification_ids), Notification.recipient_user_id == recipient_user_id,
    )).all())
    if ids:
        session.execute(update(Notification).where(
            Notification.id.in_(ids), Notification.recipient_user_id == recipient_user_id,
            Notification.read_at.is_(None),
        ).values(read_at=datetime.now(), updated_by=actor))
        session.flush()
    return ids
