"""工作台提醒同步的接收人锁与单人多条提醒。"""
from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.users import User
from app.shared.notification_writes import create_notifications


def lock_recipient(db: Session, user_id: int) -> None:
    # 与已读/同步操作串行，仍允许通知外键取得 KEY SHARE，避免锁顺序反转。
    db.scalar(select(User.id).where(User.id == user_id).with_for_update(key_share=True))


def add_numbered_notifications(
    db: Session, *, user_id: int, notification_type: str, title: str,
    entity_type: str, records: Sequence[tuple[str, str]],
) -> int:
    created = create_notifications(
        db, notification_type=notification_type, title=title, entity_type=entity_type,
        deliveries=[(user_id, entity_id, message) for entity_id, message in records],
    )
    return len(created)
