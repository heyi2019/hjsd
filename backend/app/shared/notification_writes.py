"""分润通知和工作台提醒共用的事务内批量编号与写入。"""
from collections.abc import Sequence

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import SequenceKey
from app.domain.notifications import Notification
from app.shared.numbering import allocate_numbers


def create_notifications(
    session: Session, *, notification_type: str, title: str, entity_type: str,
    deliveries: Sequence[tuple[int, str, str]], actor: str = "system",
) -> list[Notification]:
    """按（接收人 ID、来源对象 ID、正文）顺序一次取号，随来源业务一起提交或回滚。"""
    if not title.strip() or any(not message.strip() for _, _, message in deliveries):
        raise Validation("通知标题和内容不能为空")
    if not entity_type.strip() or any(not str(entity_id).strip() for _, entity_id, _ in deliveries):
        raise Validation("通知来源对象不能为空")
    numbers = allocate_numbers(session, SequenceKey.NOTIFICATION, len(deliveries))
    notifications = [
        Notification(
            notification_no=number, recipient_user_id=recipient_id, notification_type=notification_type.strip(),
            title=title.strip(), message=message.strip(), entity_type=entity_type.strip(),
            entity_id=str(entity_id).strip(), created_by=actor, updated_by=actor,
        )
        for number, (recipient_id, entity_id, message) in zip(numbers, deliveries, strict=True)
    ]
    session.add_all(notifications)
    session.flush()
    return notifications
