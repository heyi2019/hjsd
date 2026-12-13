"""微信业务会话接口。"""
from typing import Literal

from app.customers.wechat.response_schemas import ConversationExport
from fastapi import APIRouter, Depends, Query
from fastapi.responses import JSONResponse
from sqlalchemy import and_, case, func, literal, or_, select
from sqlalchemy import cast
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser, PERM_CUSTOMER_CREATE, PERM_CUSTOMER_READ, PERM_WECHAT_READ, PERM_WECHAT_EXPORT, PERM_WECHAT_MANAGE
from app.customers.profiles.customer_ops.queries import get_customer
from app.customers.profiles.customer_detail import get_customer_detail
from app.customers.profiles.customer_schemas import CustomerOptionOut
from app.customers.profiles.customers_router import _limit_customer_access
from app.customers.wechat.contact_identity import is_contact_uid
from app.customers.wechat.customer_registration import eligible_contact, link_local_contact, register_private_contact
from app.customers.wechat.customer_search import customer_options
from app.customers.wechat.schemas import ContactLink, ContactPreview, CustomerLinks
from app.customers.wechat.service import get_conversation, link_customers, output
from app.domain.enums import AuditAction
from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatFollowup, WechatMessage
from app.domain.options import OptionSet
from app.domain.wechat_ai import WechatAnalysis, WechatImage, WechatVoice
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.fixed_option_codes import WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE

router = APIRouter(tags=["微信业务会话"])
read_wechat = require_permissions(PERM_WECHAT_READ)
export_wechat = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_EXPORT)
manage_wechat = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE)


@router.get("/wechat/conversations")
def list_conversations(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    conversation_id: int | None = Query(default=None, gt=0, le=9223372036854775807),
    keyword: str | None = Query(default=None, max_length=128),
    message_keyword: str | None = Query(default=None, min_length=1, max_length=128, pattern=r"^[^\x00]+$"),
    last_message_from: int | None = Query(default=None, ge=0, le=253402300799),
    last_message_to: int | None = Query(default=None, ge=0, le=253402300799),
    kind: Literal["PRIVATE", "GROUP"] | None = None,
    linked: bool | None = None,
    owner_id: int | None = Query(default=None, gt=0),
    customer_id: int | None = Query(default=None, gt=0),
    followup_state: Literal['UNRECORDED', 'UNSET', 'SET'] | None = None,
    followup_status: str | None = Query(default=None, min_length=1, max_length=64, pattern=r'^[A-Za-z0-9_-]+$'),
    business_type: str | None = Query(default=None, min_length=1, max_length=32, pattern=r'^[A-Z][A-Z0-9_]*$'),
    intention: Literal['HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'] | None = None,
    db: Session = Depends(get_db),
    user: CurrentUser = read_wechat,
) -> dict:
    # 旧助手已导入的公众号和系统会话不再进入线索列表，保留历史记录。
    source = func.lower(WechatConversation.source_id)
    filters = [
        ~source.startswith('gh_', autoescape=True),
        source.not_in(('brandsessionholder', 'brandservicesessionholder', '@placeholder_foldgroup',
                       'filehelper', 'weixin', 'fmessage', 'newsapp', 'medianote', 'floatbottle',
                       'qmessage', 'tmessage', 'qqmail', 'mphelper', 'cmb4008205555')),
    ]
    if conversation_id is not None:
        filters.append(WechatConversation.id == conversation_id)
    if last_message_from is not None and last_message_to is not None and last_message_from > last_message_to:
        raise Validation('最近沟通时间起点不能晚于终点')
    if followup_status is not None and followup_state in ('UNRECORDED', 'UNSET'):
        raise Validation('跟进状态筛选条件不兼容')
    if followup_status in WECHAT_FOLLOWUP_RESERVED_CODES:
        raise Validation('跟进状态不能使用保留编码')
    if keyword:
        pattern, escape = like_contains(keyword)
        filters.append(WechatConversation.name.like(pattern, escape=escape))
    if message_keyword is not None:
        if not message_keyword.strip():
            raise Validation('消息关键词不能为空')
        pattern, escape = like_contains(message_keyword)
        filters.append(select(WechatMessage.id)
            .outerjoin(WechatVoice, WechatVoice.message_id == WechatMessage.id)
            .outerjoin(WechatImage, WechatImage.message_id == WechatMessage.id)
            .where(
                WechatMessage.conversation_id == WechatConversation.id,
                or_(WechatMessage.content.like(pattern, escape=escape),
                    and_(WechatVoice.status == 'COMPLETE', WechatVoice.transcript.like(pattern, escape=escape)),
                    and_(WechatImage.status == 'COMPLETE', WechatImage.recognition_text.like(pattern, escape=escape))),
            ).exists())
    last_message = (select(func.max(WechatMessage.sent_at))
                    .where(WechatMessage.conversation_id == WechatConversation.id)
                    .correlate(WechatConversation).scalar_subquery())
    if last_message_from is not None or last_message_to is not None:
        if last_message_from is not None:
            filters.append(last_message >= last_message_from)
        if last_message_to is not None:
            filters.append(last_message <= last_message_to)
    if kind:
        filters.append(WechatConversation.kind == kind)
    if owner_id is not None:
        filters.append(WechatConversation.owner_id == owner_id)
    relation = select(WechatConversationCustomer.id).where(WechatConversationCustomer.conversation_id == WechatConversation.id)
    if customer_id is not None:
        if PERM_CUSTOMER_READ not in user.permissions:
            raise PermissionDenied('缺少客户查看权限')
        get_customer(db, customer_id, user)
        filters.append(relation.where(WechatConversationCustomer.customer_id == customer_id).exists())
    if linked is not None:
        filters.append(relation.exists() if linked else ~relation.exists())
    latest = (select(WechatAnalysis.id).where(WechatAnalysis.conversation_id == WechatConversation.id,
              WechatAnalysis.status == 'COMPLETE', WechatAnalysis.kind == 'BATCH_SUMMARY')
              .order_by(WechatAnalysis.id.desc()).limit(1).correlate(WechatConversation).scalar_subquery())
    confirmed_table = WechatAnalysis.__table__.alias('confirmed_analysis')
    latest_confirmed = (select(WechatAnalysis.id).where(WechatAnalysis.conversation_id == WechatConversation.id,
                        WechatAnalysis.status == 'COMPLETE', WechatAnalysis.kind == 'BATCH_SUMMARY',
                        WechatAnalysis.manual_summary.is_not(None))
                        .order_by(WechatAnalysis.updated_at.desc(), WechatAnalysis.id.desc()).limit(1)
                        .correlate(WechatConversation).scalar_subquery())
    covered_json = cast(WechatAnalysis.message_ids, JSONB)
    covered_array = case((func.jsonb_typeof(covered_json) == 'array', covered_json), else_=cast(literal('[]'), JSONB))
    covered_ids = func.jsonb_array_elements(covered_array).table_valued('value').alias('covered_ids')
    current_ids = (select(func.to_jsonb(WechatMessage.id))
                   .where(WechatMessage.conversation_id == WechatConversation.id)
                   .correlate(WechatConversation, WechatAnalysis))
    covered = select(covered_ids.c.value).select_from(covered_ids).correlate(WechatConversation, WechatAnalysis)
    uncovered = current_ids.except_(covered).exists()
    updated_voice = (select(WechatVoice.id).join(WechatMessage, WechatMessage.id == WechatVoice.message_id)
                     .where(WechatMessage.conversation_id == WechatConversation.id, WechatVoice.status == 'COMPLETE',
                            WechatVoice.transcript.is_not(None), WechatVoice.updated_at >= WechatAnalysis.created_at)
                     .correlate(WechatConversation, WechatAnalysis).exists())
    updated_image = (select(WechatImage.id).join(WechatMessage, WechatMessage.id == WechatImage.message_id)
                     .where(WechatMessage.conversation_id == WechatConversation.id, WechatImage.status == 'COMPLETE',
                            WechatImage.recognition_text.is_not(None), WechatImage.updated_at >= WechatAnalysis.created_at)
                     .correlate(WechatConversation, WechatAnalysis).exists())
    if business_type is not None:
        filters.append(cast(WechatAnalysis.lead_data['business_types'], JSONB).contains([business_type]))
    if intention is not None:
        filters.extend([WechatAnalysis.id.is_not(None), func.coalesce(WechatAnalysis.lead_data['intention'].as_string(), 'UNKNOWN') == intention])
    latest_followup_id = (select(WechatFollowup.id).where(WechatFollowup.conversation_id == WechatConversation.id,
                          WechatFollowup.customer_id == customer_id).order_by(WechatFollowup.id.desc()).limit(1)
                          .correlate(WechatConversation).scalar_subquery())
    if followup_state == 'UNRECORDED':
        filters.append(WechatFollowup.id.is_(None))
    elif followup_state == 'UNSET':
        filters.extend([WechatFollowup.id.is_not(None), WechatFollowup.status_code.is_(None)])
    elif followup_state == 'SET':
        filters.extend([WechatFollowup.id.is_not(None), WechatFollowup.status_code.is_not(None)])
    if followup_status is not None:
        filters.append(WechatFollowup.status_code == followup_status)
    source = (WechatConversation.__table__.outerjoin(WechatAnalysis.__table__, WechatAnalysis.id == latest)
              .outerjoin(WechatFollowup.__table__, WechatFollowup.id == latest_followup_id)
              .outerjoin(confirmed_table, confirmed_table.c.id == latest_confirmed))
    total = db.scalar(select(func.count()).select_from(source).where(*filters)) or 0
    rows = db.execute(select(WechatConversation, WechatAnalysis, last_message, uncovered, or_(updated_voice, updated_image), WechatFollowup, confirmed_table.c.id, confirmed_table.c.manual_summary, confirmed_table.c.updated_by, confirmed_table.c.updated_at).select_from(source).where(*filters).order_by(WechatConversation.id.desc()).limit(limit).offset(offset)).all()
    links = db.execute(select(WechatConversationCustomer.conversation_id, WechatConversationCustomer.customer_id).where(WechatConversationCustomer.conversation_id.in_([row.id for row, *_ in rows]))).all()
    grouped: dict[int, list[int]] = {row.id: [] for row, *_ in rows}
    for conversation_id, customer_id in links:
        grouped[conversation_id].append(customer_id)
    def analysis_output(analysis, has_new_messages, has_updated_recognition):
        if analysis is None:
            return None
        lead = analysis.lead_data if isinstance(analysis.lead_data, dict) else {}
        return {'id': analysis.id, 'summary': analysis.summary, 'business_types': lead.get('business_types', []),
                'business_type_labels': lead.get('business_type_labels', {}),
                'intention': lead.get('intention', 'UNKNOWN'), 'demand': lead.get('demand'), 'follow_up': lead.get('follow_up'),
                'evidence_ids': analysis.evidence_ids, 'analyzed_at': analysis.created_at.isoformat(), 'message_count': len(analysis.message_ids) if isinstance(analysis.message_ids, list) else 0,
                'has_new_messages': has_new_messages, 'has_updated_recognition': has_updated_recognition}
    status_set = db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_FOLLOWUP_STATUS_CODE))
    status_labels = {item.get('value'):item.get('label') for item in (status_set.options or []) if isinstance(item, dict)} if status_set else {}
    def followup_output(item):
        if item is None:
            return None
        return {'id':item.id, 'customer_id':item.customer_id, 'status_code':item.status_code,
                'status_label':status_labels.get(item.status_code, item.status_label_snapshot), 'created_at':item.created_at.isoformat()}
    def confirmation_output(analysis, confirmed_id, summary, actor, confirmed_at):
        if confirmed_id is None:
            return None
        return {'analysis_id': confirmed_id, 'summary': summary, 'confirmed_by': actor,
                'confirmed_at': confirmed_at.isoformat(), 'is_latest_analysis': analysis is not None and analysis.id == confirmed_id}
    return {"items": [{"id": row.id, "source_id": row.source_id, "name": row.name, "kind": row.kind, "account": row.account, "owner_id": row.owner_id, "can_manage": PERM_WECHAT_MANAGE in user.permissions and (user.is_admin or row.owner_id == user.id), "customer_ids": sorted(grouped[row.id]), 'latest_analysis': analysis_output(analysis, has_new, updated), 'last_message_at': last_at, 'latest_followup': followup_output(followup), 'latest_manual_confirmation': confirmation_output(analysis, confirmed_id, manual_summary, confirmed_by, confirmed_at)} for row, analysis, last_at, has_new, updated, followup, confirmed_id, manual_summary, confirmed_by, confirmed_at in rows], "total": total, "limit": limit, "offset": offset}


@router.get("/wechat/conversations/{conversation_id}/messages")
def list_messages(
    conversation_id: int,
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    order: Literal['asc', 'desc'] = 'asc',
    db: Session = Depends(get_db),
    user: CurrentUser = read_wechat,
) -> dict:
    item = get_conversation(db, conversation_id)
    where = WechatMessage.conversation_id == item.id
    total = db.scalar(select(func.count()).select_from(WechatMessage).where(where)) or 0
    ordering = (WechatMessage.sent_at.desc(), WechatMessage.id.desc()) if order == 'desc' else (WechatMessage.sent_at.asc(), WechatMessage.id.asc())
    rows = db.scalars(select(WechatMessage).where(where).order_by(*ordering).limit(limit).offset(offset)).all()
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"limit": limit, "offset": offset, "order": order})
    return {"items": [{"id": r.id, "source_id": r.source_id, "sent_at": r.sent_at, "sender": r.sender, "kind": r.kind, "content": r.content} for r in rows], "total": total, "limit": limit, "offset": offset}


@router.get("/wechat/conversations/{conversation_id}/messages/{message_id}")
def get_message(conversation_id: int, message_id: int, db: Session = Depends(get_db), user: CurrentUser = read_wechat) -> dict:
    item = get_conversation(db, conversation_id)
    row = db.scalar(select(WechatMessage).where(WechatMessage.id == message_id, WechatMessage.conversation_id == item.id))
    if row is None:
        raise NotFound("微信消息不存在")
    record_audit(db, action=AuditAction.WECHAT_READ, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"message_id": row.id})
    return {"id": row.id, "source_id": row.source_id, "sent_at": row.sent_at, "sender": row.sender, "kind": row.kind, "content": row.content}


@router.get("/wechat/conversations/{conversation_id}/export", response_model=ConversationExport, response_model_exclude_unset=True)
def export_messages(conversation_id: int, db: Session = Depends(get_db), user: CurrentUser = export_wechat) -> JSONResponse:
    item = get_conversation(db, conversation_id)
    rows = db.scalars(select(WechatMessage).where(WechatMessage.conversation_id == item.id).order_by(WechatMessage.sent_at, WechatMessage.id)).all()
    record_audit(db, action=AuditAction.WECHAT_EXPORT, entity_type="wechat_conversation", entity_id=item.id, actor=user.username, after={"export": True, "count": len(rows)})
    return JSONResponse(content={"conversation": output(db, item), "messages": [{"id": r.id, "source_id": r.source_id, "sent_at": r.sent_at, "sender": r.sender, "kind": r.kind, "content": r.content} for r in rows]}, headers={"Content-Disposition": f"attachment; filename=wechat-{item.id}.json", "Cache-Control": "no-store"})


@router.post("/wechat/contact-links")
def confirm_contact_link(payload: ContactLink, db: Session = Depends(get_db),
                         user: CurrentUser = require_permissions(PERM_WECHAT_READ, PERM_WECHAT_MANAGE,
                                                                 PERM_CUSTOMER_READ)) -> dict:
    return output(db, link_local_contact(db, payload, user))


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
    item = get_conversation(db, conversation_id)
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
    item = get_conversation(db, conversation_id)
    if not eligible_contact(item, user):
        raise PermissionDenied("仅支持本人已同步的微信好友私信")
    register_private_contact(db, item, user, manual=True)
    result = customer_cards(conversation_id, db, user)
    if not result['linked']:
        raise Validation("无法建档，请确认已同步对方消息，或在 ERP 核对同名客户及微信绑定。")
    return result


@router.put("/wechat/conversations/{conversation_id}/customers")
def set_customers(conversation_id: int, payload: CustomerLinks, db: Session = Depends(get_db), user: CurrentUser = manage_wechat) -> dict:
    item = get_conversation(db, conversation_id)
    if not user.is_admin and item.owner_id != user.id:
        raise PermissionDenied("只能维护自己的会话")
    link_customers(db, item, payload.customer_ids, payload.expected_customer_ids, user)
    return output(db, item)
