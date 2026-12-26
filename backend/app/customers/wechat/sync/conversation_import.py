"""校验同步范围并导入微信会话及消息。"""
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.core.errors import Conflict, Validation
from app.customers.wechat.schemas import ImportIn
from app.customers.wechat.sync.sync_scope import SyncScopeError, validate_batch
from app.domain.enums import AuditAction
from app.domain.wechat import WechatConversation, WechatMessage
from app.shared.audit import record_audit


def import_conversation(db: Session, payload: ImportIn, user_id: int, actor: str) -> WechatConversation:
    try:
        validate_batch({(payload.account, payload.conversation)}, [{"account": payload.account, "conversation": payload.conversation, "server_id": m.server_id} for m in payload.messages])
    except SyncScopeError as exc:
        raise Validation(str(exc)) from exc
    db.execute(insert(WechatConversation).values(owner_id=user_id, account=payload.account, source_id=payload.conversation, name=payload.name, kind=payload.kind, created_by=actor, updated_by=actor).on_conflict_do_nothing(constraint="uq_wechat_conversation_source"))
    item = db.scalar(select(WechatConversation).where(WechatConversation.owner_id == user_id, WechatConversation.account == payload.account, WechatConversation.source_id == payload.conversation).with_for_update())
    if item.kind != payload.kind:
        raise Conflict("微信会话类型不一致")
    if payload.name.strip() and payload.name != item.source_id and item.name != payload.name:
        item.name = payload.name
        item.updated_by = actor
    source_ids = [msg.server_id for msg in payload.messages]
    existing_by_id = {row.source_id: row for row in db.scalars(select(WechatMessage).where(WechatMessage.conversation_id == item.id, WechatMessage.source_id.in_(source_ids))).all()}
    for msg in payload.messages:
        existing = existing_by_id.get(msg.server_id)
        if existing:
            if (existing.sent_at, existing.sender, existing.kind, existing.content) != (msg.sent_at, msg.sender, msg.kind, msg.content):
                raise Conflict("消息来源标识冲突，需人工核对")
            continue
        db.add(WechatMessage(conversation_id=item.id, source_id=msg.server_id, sent_at=msg.sent_at, sender=msg.sender, kind=msg.kind, content=msg.content))
    db.flush()
    record_audit(db, action=AuditAction.WECHAT_SYNC, entity_type="wechat_conversation", entity_id=item.id, actor=actor, after={"count": len(payload.messages)})
    return item
