"""附件软删除与审计。"""
from __future__ import annotations


from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.errors import NotFound
from app.core.time import now_second
from app.core.security import CurrentUser
from app.domain.attachments import Attachment
from app.domain.enums import AuditAction
from app.settings.attachments.access import assert_permission, assert_visible, load_target


def delete_attachment(
    session: Session, attachment_id: int, *, user: CurrentUser
) -> Attachment:
    item = session.get(Attachment, attachment_id, with_for_update=True, populate_existing=True)
    if item is None:
        raise NotFound("附件不存在", details={"attachment_id": attachment_id})
    target = load_target(session, item.entity_type, item.entity_id)
    assert_permission(user, target, write=False)
    assert_visible(session, user, target)
    assert_permission(user, target, write=True)
    if item.deleted_at is not None:
        return item
    item.deleted_at = now_second()
    item.updated_by = user.username
    session.flush()
    record_audit(
        session,
        action=AuditAction.ATTACHMENT_DELETE,
        entity_type=item.entity_type,
        entity_id=item.entity_id,
        actor=user.username,
        after={"attachment_id": item.id, "file_name": item.file_name, "deleted_at": item.deleted_at.isoformat()},
        reason="附件软删除，保留审计与文件追溯",
    )
    return item
