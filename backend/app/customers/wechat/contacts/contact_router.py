"""微信联系人预览、建档及客户关联。"""
from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_CUSTOMER_CREATE, PERM_CUSTOMER_READ, PERM_WECHAT_READ, PERM_WECHAT_MANAGE
from app.customers.profiles.customer_ops.queries import get_customer
from app.customers.profiles.customer_detail import get_customer_detail
from app.customers.profiles.customer_schemas import CustomerOptionOut
from app.customers.shared.access import limit_customer_access
from app.customers.shared.wechat_contact_identity import is_contact_uid
from app.customers.wechat.contacts.customer_registration import eligible_contact, link_local_contact, register_private_contact
from app.customers.wechat.contacts.customer_search import customer_options
from app.customers.wechat.schemas import ContactLink, ContactPreview, CustomerLinks
from app.customers.wechat.conversations.service import get_conversation, link_customers, output
from app.domain.wechat import WechatConversationCustomer
from app.settings.auth.session import require_permissions


router = APIRouter(tags=["微信业务会话"])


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
    limit_customer_access(user, "options", 120)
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
    limit_customer_access(user, "options", 120)
    matches = customer_options(db, user, payload.source_id, owner_id=user.id)
    cards = _visible_cards(db, [matches[0].id], user) if len(matches) == 1 else []
    manage = PERM_WECHAT_MANAGE in user.permissions
    return dict(items=[], linked=False, uid_matches=matches, preview=cards[0] if cards else None,
                can_link=manage, can_register=manage and not matches and user.can_write_customer_contacts() and PERM_CUSTOMER_CREATE in user.permissions)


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
