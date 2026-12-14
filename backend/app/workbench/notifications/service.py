"""系统通知服务：只负责提醒的生成、查询和已读状态。"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.shared.numbering import allocate_numbers
from app.domain.enums import SequenceKey
from app.domain.notifications import Notification

PROFIT_PENDING = "PROFIT_PENDING"
PROFIT_ALLOCATED = "PROFIT_ALLOCATED"
PROFIT_REMOVED = "PROFIT_REMOVED"
INVENTORY_AGING = "INVENTORY_AGING"
DEPOSIT_OUTSTANDING = "DEPOSIT_OUTSTANDING"
INSTALLMENT_DUE = "INSTALLMENT_DUE"
INSTALLMENT_OVERDUE = "INSTALLMENT_OVERDUE"


PENDING_MESSAGE = "你经手的 {order_no} 已售出，分润待配置。"
ALLOCATED_MESSAGE = "{order_no} 分润已配置，查看你的分润明细。"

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


def create_notification(
    session: Session,
    *,
    recipient_user_id: int,
    notification_type: str,
    title: str,
    message: str,
    entity_type: str,
    entity_id: str,
    actor: str = "system",
) -> Notification:
    """创建一条用户通知；调用方与来源业务动作共用同一事务。"""
    return create_notifications(
        session, recipient_user_ids=[recipient_user_id], notification_type=notification_type,
        title=title, message=message, entity_type=entity_type, entity_id=entity_id, actor=actor,
    )[0]


def create_notifications(
    session: Session, *, recipient_user_ids: list[int], notification_type: str,
    title: str, message: str, entity_type: str, entity_id: str, actor: str = "system",
) -> list[Notification]:
    """向多个收件人发送相同通知，编号和通知在当前事务中一起写入。"""
    if not title.strip() or not message.strip():
        raise Validation("通知标题和内容不能为空")
    if not entity_type.strip() or not str(entity_id).strip():
        raise Validation("通知来源对象不能为空")
    numbers = allocate_numbers(session, SequenceKey.NOTIFICATION, len(recipient_user_ids))
    notifications = [Notification(
        notification_no=number,
        recipient_user_id=recipient_user_id,
        notification_type=notification_type.strip(),
        title=title.strip(),
        message=message.strip(),
        entity_type=entity_type.strip(),
        entity_id=str(entity_id).strip(),
        created_by=actor,
        updated_by=actor,
    ) for number, recipient_user_id in zip(numbers, recipient_user_ids, strict=True)]
    session.add_all(notifications)
    session.flush()
    return notifications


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


__all__ = [
    "INVENTORY_AGING",
    "DEPOSIT_OUTSTANDING", "INSTALLMENT_DUE",
    "INSTALLMENT_OVERDUE",
    "PROFIT_ALLOCATED",
    "PROFIT_PENDING",
    "create_notification",
    "create_notifications",
    "mark_read_batch",
]
