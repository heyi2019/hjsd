"""构造指定来源和收件人的未读消息。"""
from __future__ import annotations

from app.shared.notification_writes import create_notifications


def _make_unread(seeded_db, *, recipient_user_id=2, notification_type="SYSTEM", title="测试通知",
                 message="内容", entity_type="rebate", entity_id="RB-1"):
    return create_notifications(
        seeded_db, notification_type=notification_type, title=title, entity_type=entity_type,
        deliveries=[(recipient_user_id, entity_id, message)], actor="pytest",
    )[0]
