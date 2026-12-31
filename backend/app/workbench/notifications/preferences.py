"""按收件人读取追加式个人操作。每条消息以最后一次操作为准。"""
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.dialects.postgresql import distinct_on

from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.foundation import AuditLog
from app.domain.notifications import Notification
from app.domain.users import User
from app.shared.audit import record_audit
from .visibility import visibility_filter

ENTITY = "notification_preference"
PIN = "NOTIFICATION_PIN"
UNPIN = "NOTIFICATION_UNPIN"
DELETE = "NOTIFICATION_DELETE"


def personal_state(uid: int):
    key = AuditLog.after_json["notification_id"].as_integer()
    return select(key.label("notice"), AuditLog.action, AuditLog.id.label("sequence")).where(
        AuditLog.entity_type == ENTITY, AuditLog.entity_id == str(uid),
    ).ext(distinct_on(key)).order_by(key, AuditLog.id.desc()).subquery()


def not_deleted(uid: int):
    return ~Notification.id.in_(select(AuditLog.after_json["notification_id"].as_integer()).where(
        AuditLog.entity_type == ENTITY, AuditLog.entity_id == str(uid), AuditLog.action == DELETE,
    ))


def revision(db: Session, uid: int):
    change = select(func.max(AuditLog.id)).where(
        AuditLog.entity_type == ENTITY, AuditLog.entity_id == str(uid)).scalar_subquery()
    read = select(func.max(Notification.read_at)).where(Notification.recipient_user_id == uid).scalar_subquery()
    number, last = db.execute(select(change, read)).one()
    return f"{number or 0}/{last or ''}"


def manage(db: Session, user: CurrentUser, ids: list[int], action: str):
    db.scalar(select(User.id).where(User.id == user.id).with_for_update())
    rows = db.scalars(select(Notification).where(
        Notification.recipient_user_id == user.id, Notification.id.in_(ids), not_deleted(user.id),
        visibility_filter(db, user),
    ).order_by(Notification.id).with_for_update()).all()
    if not rows or len(rows) != len(set(ids)):
        raise Validation("消息已移除或不可见，请刷新后重试")
    for row in rows:
        if action in ("delete", "read") and row.read_at is None:
            row.read_at = datetime.now()
            row.updated_by = user.username
        if action != "read":
            record_audit(db, actor=user.username, entity_type=ENTITY, entity_id=user.id,
                         action={"pin": PIN, "unpin": UNPIN, "delete": DELETE}[action],
                         after={"notification_id": row.id}, flush=False)
    db.flush()
    return {"ids": [row.id for row in rows]}
