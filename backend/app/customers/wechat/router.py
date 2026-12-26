"""微信业务会话接口。"""
from typing import Annotated, Literal

from app.customers.wechat.response_schemas import ConversationExport
from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_CUSTOMER_CREATE, PERM_CUSTOMER_READ, PERM_WECHAT_READ, PERM_WECHAT_EXPORT, PERM_WECHAT_MANAGE
from app.customers.profiles.customer_ops.queries import get_customer
from app.customers.profiles.customer_detail import get_customer_detail
from app.customers.profiles.customer_schemas import CustomerOptionOut
from app.customers.profiles.customers_router import _limit_customer_access
from app.customers.wechat_contact_identity import is_contact_uid
from app.customers.wechat.contacts.customer_registration import eligible_contact, link_local_contact, register_private_contact
from app.customers.wechat.contacts.customer_search import customer_options
from app.customers.wechat.conversation_queries import conversation_page, manageable_ids
from app.customers.wechat.schemas import ContactLink, ContactPreview, ConversationFilters, ConversationPage, CustomerLinks
from app.customers.wechat.service import get_conversation, link_customers, output
from app.domain.enums import AuditAction
from app.domain.wechat import WechatConversationCustomer, WechatMessage
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit

router = APIRouter(tags=["微信业务会话"])
read_wechat = require_permissions(PERM_WECHAT_READ)
export_wechat = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)
manage_wechat = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)


@router.get("/wechat/conversations")
def list_conversations(
    params: Annotated[ConversationPage, Query()],
    db: Session = Depends(get_db),
    user: CurrentUser = read_wechat,
) -> dict:
    return conversation_page(db, user, params)


@router.get("/wechat/conversations/manageable-ids")
def select_manageable_conversations(
    params: Annotated[ConversationFilters, Query()],
    db: Session = Depends(get_db),
    user: CurrentUser = manage_wechat,
) -> list[int]:
    return manageable_ids(db, user, params)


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
    where = WechatMessage.conversation_id == item.id
    total = db.scalar(select(func.count()).select_from(WechatMessage).where(where)) or 0
    ordering = (WechatMessage.sent_at.desc(), WechatMessage.id.desc()) if order == 'desc' else (WechatMessage.sent_at.asc(), WechatMessage.id.asc())
    page = select(WechatMessage.id).where(where).order_by(*ordering).limit(limit).offset(offset)
    rows = db.execute(select(
        WechatMessage.id, WechatMessage.source_id, WechatMessage.sent_at, WechatMessage.sender,
        WechatMessage.kind, WechatMessage.content,
    ).where(WechatMessage.id.in_(page)).order_by(*ordering))
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"limit": limit, "offset": offset, "order": order})
    return {"items": [{"id": r.id, "source_id": r.source_id, "sent_at": r.sent_at, "sender": r.sender, "kind": r.kind, "content": r.content} for r in rows], "total": total, "limit": limit, "offset": offset}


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


@router.post("/wechat/contact-links")
def confirm_contact_link(payload: ContactLink, db: Session = Depends(get_db),
                         user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE,
                                                                 PERM_CUSTOMER_READ)) -> dict:
    return output(db, link_local_contact(db, payload, user), user)


@router.get("/wechat/customer-options")
def search_customer_options(
    keyword: str = Query(min_length=1, max_length=128, pattern=r"^[^\x00]+$"),
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_CUSTOMER_READ),
) -> dict[str, list[CustomerOptionOut]]:
    keyword = keyword.strip()
    if not keyword:
        raise Validation("请输入客户姓名、编号或微信 UID")
    _limit_customer_access(user, "options", 120)
    return {"items": customer_options(db, user, keyword, owner_id=user.id)}


def _visible_cards(db, ids, user):
    cards = []
    for customer_id in ids:
        try:
            customer = get_customer(db, customer_id, user)
        except (NotFound, PermissionDenied):
            continue
        card = dict(customer_no=customer.customer_no, name=customer.display_name)
        if len(ids) == 1:
            detail = get_customer_detail(db, customer_id, user)
            overview = detail['overview']
            card['transactions'] = [
                {key: order[key] for key in ('order_no', 'trade_date', 'status')}
                for order in detail['business']
            ]
            card.update(tags=customer.tags or [], source=customer.source, orders=overview['order_count'],
                        active=overview['active_order_count'], last_trade=overview['last_trade_date'])
        cards.append(card)
    return cards


@router.post("/wechat/contact-preview")
def preview_contact(payload: ContactPreview, db: Session = Depends(get_db),
                    user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_CUSTOMER_READ)) -> dict:
    _limit_customer_access(user, "options", 120)
    matches = customer_options(db, user, payload.source_id, owner_id=user.id)
    cards = _visible_cards(db, [matches[0].id], user) if len(matches) == 1 else []
    manage = PERM_WECHAT_MANAGE in user.permissions
    return dict(items=[], linked=False, uid_matches=matches, preview=cards[0] if cards else None,
                can_link=manage, can_register=manage and not matches and PERM_CUSTOMER_CREATE in user.permissions)


@router.get("/wechat/conversations/{conversation_id}/customer-cards")
def customer_cards(conversation_id: int, db: Session = Depends(get_db),
                   user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_CUSTOMER_READ)) -> dict:
    item = get_conversation(db, conversation_id, user)
    if not user.is_admin and item.owner_id != user.id:
        raise PermissionDenied("只能查看自己的会话档案")
    ids = db.scalars(select(WechatConversationCustomer.customer_id).where(
        WechatConversationCustomer.conversation_id == item.id).order_by(WechatConversationCustomer.customer_id)).all()
    cards = _visible_cards(db, ids, user)
    result = {'items': cards, 'linked': bool(ids), 'can_register': False}
    if (not ids and PERM_WECHAT_MANAGE in user.permissions and item.kind == 'PRIVATE'
            and is_contact_uid(item.account, item.source_id)):
        matches = customer_options(db, user, item.source_id, owner_id=item.owner_id)
        if matches:
            result['uid_matches'] = matches
        else:
            result['can_register'] = eligible_contact(item, user)
    return result


@router.post("/wechat/conversations/{conversation_id}/customer-cards")
def register_customer_card(conversation_id: int, db: Session = Depends(get_db),
                           user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE,
                                                                   PERM_CUSTOMER_READ, PERM_CUSTOMER_CREATE)) -> dict:
    item = get_conversation(db, conversation_id, user)
    if not eligible_contact(item, user):
        raise PermissionDenied("仅支持本人已同步的微信好友私信")
    register_private_contact(db, item, user, manual=True)
    result = customer_cards(conversation_id, db, user)
    if not result['linked']:
        raise Validation("无法建档，请确认已同步对方消息，或在 ERP 核对同名客户及微信绑定。")
    return result


@router.put("/wechat/conversations/{conversation_id}/customers")
def set_customers(conversation_id: int, payload: CustomerLinks, db: Session = Depends(get_db),
                  user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE, PERM_CUSTOMER_READ)) -> dict:
    item = get_conversation(db, conversation_id, user)
    if not user.is_admin and item.owner_id != user.id:
        raise PermissionDenied("只能维护自己的会话")
    link_customers(db, item, payload.customer_ids, payload.expected_customer_ids, user)
    return output(db, item, user)
