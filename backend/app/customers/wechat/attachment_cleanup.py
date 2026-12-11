"""移除不再保留的微信附件原文件表，并记录操作。"""
from sqlalchemy import inspect, text
from sqlalchemy.orm import Session

from app.domain.enums import AuditAction
from app.shared.audit import record_audit


def remove_attachment_table(connection):
    if not inspect(connection).has_table('wechat_attachments'):
        return 0
    count = connection.scalar(text('SELECT count(*) FROM wechat_attachments'))
    with Session(bind=connection) as session:
        record_audit(session, action=AuditAction.WECHAT_ATTACHMENT_PURGE, entity_type='wechat_attachment',
                     actor='system', after={'removed_count': count})
        session.flush()
    connection.execute(text('DROP TABLE wechat_attachments'))
    return count
