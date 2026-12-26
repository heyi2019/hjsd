"""会话消息读取与导出。"""
from typing import Literal
from app.customers.wechat.response_schemas import ConversationExport
from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.errors import NotFound
from app.core.security import CurrentUser, PERM_WECHAT_READ, PERM_WECHAT_EXPORT
from app.customers.wechat.conversations.message_queries import message_page
from app.customers.wechat.conversations.service import get_conversation, output
from app.domain.enums import AuditAction
from app.domain.wechat import WechatMessage
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit


router = APIRouter(tags=["微信业务会话"])
read_wechat = require_permissions(PERM_WECHAT_READ)
export_wechat = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)


@router.get("/wechat/conversations/{conversation_id}/messages")
def list_messages(
    conversation_id: int,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    order: Literal['asc', 'desc'] = 'asc',
    db: Session = Depends(get_db),
    user: CurrentUser = read_wechat,
) -> dict:
    item = get_conversation(db, conversation_id, user)
    result = message_page(db, item.id, limit, offset, order)
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"limit": limit, "offset": offset, "order": order})
    return result


@router.get("/wechat/conversations/{conversation_id}/messages/{message_id}")
def get_message(conversation_id: int, message_id: int, db: Session = Depends(get_db), user: CurrentUser = read_wechat) -> dict:
    item = get_conversation(db, conversation_id, user)
    row = db.scalar(select(WechatMessage).where(WechatMessage.id == message_id, WechatMessage.conversation_id == item.id))
    if row is None:
        raise NotFound("微信消息不存在")
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"message_id": row.id})
    return {"id": row.id, "source_id": row.source_id, "sent_at": row.sent_at, "sender": row.sender, "kind": row.kind, "content": row.content}


@router.get("/wechat/conversations/{conversation_id}/export", response_model=ConversationExport, response_model_exclude_unset=True)
def export_messages(conversation_id: int, db: Session = Depends(get_db), user: CurrentUser = export_wechat) -> JSONResponse:
    item = get_conversation(db, conversation_id, user)
    rows = db.scalars(select(WechatMessage).where(WechatMessage.conversation_id == item.id).order_by(WechatMessage.sent_at, WechatMessage.id)).all()
    record_audit(db, action=AuditAction.WECHAT_EXPORT, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"export": True, "count": len(rows)})
    return JSONResponse(content={"conversation": output(db, item, user), "messages": [{"id": r.id, "source_id": r.source_id, "sent_at": r.sent_at, "sender": r.sender, "kind": r.kind, "content": r.content} for r in rows]}, headers={"Content-Disposition": f"attachment; filename=wechat-{item.id}.json", "Cache-Control": "no-store"})
