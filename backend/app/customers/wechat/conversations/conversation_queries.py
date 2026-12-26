"""微信会话目录和批量选择共享筛选，选取标识时无需装配消息及分析详情。"""
from sqlalchemy import Select, and_, case, cast, func, literal, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Session

from app.shared.scope import visible_customer_ids, wechat_owner_ids
from app.core.errors import PermissionDenied, Validation
from app.core.like_pattern import like_contains
from app.core.security import CurrentUser, PERM_CUSTOMER_READ, PERM_WECHAT_FOLLOWUP, PERM_WECHAT_MANAGE
from app.customers.profiles.customer_ops.queries import get_customer
from app.customers.wechat.schemas import MAX_BATCH_CONVERSATIONS, ConversationFilters, ConversationPage
from app.domain.options import OptionSet
from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatFollowup, WechatMessage
from app.domain.wechat_ai import WechatAnalysis, WechatImage, WechatVoice
from app.shared.options.fixed_option_codes import WECHAT_FOLLOWUP_RESERVED_CODES, WECHAT_FOLLOWUP_STATUS_CODE


_LAST_MESSAGE = (
    select(func.max(WechatMessage.sent_at))
    .where(WechatMessage.conversation_id == WechatConversation.id)
    .correlate(WechatConversation).scalar_subquery()
)


def visible_conversation_ids(
    db: Session, user: CurrentUser, params: ConversationFilters,
) -> Select[tuple[int]]:
    # 旧助手已导入的公众号和系统会话不再进入线索列表，保留历史记录。
    source_id = func.lower(WechatConversation.source_id)
    filters = [
        ~source_id.startswith('gh_', autoescape=True),
        source_id.not_in(('brandsessionholder', 'brandservicesessionholder', '@placeholder_foldgroup',
                       'filehelper', 'weixin', 'fmessage', 'newsapp', 'medianote', 'floatbottle',
                       'qmessage', 'tmessage', 'qqmail', 'mphelper', 'cmb4008205555')),
    ]
    owners = wechat_owner_ids(db, user)
    if owners is not None:
        filters.append(WechatConversation.owner_id.in_(owners))
    if params.conversation_id is not None:
        filters.append(WechatConversation.id == params.conversation_id)
    if params.last_message_from is not None and params.last_message_to is not None and params.last_message_from > params.last_message_to:
        raise Validation('最近沟通时间起点不能晚于终点')
    if params.followup_status is not None and params.followup_state in ('UNRECORDED', 'UNSET'):
        raise Validation('跟进状态筛选条件不兼容')
    if params.followup_status in WECHAT_FOLLOWUP_RESERVED_CODES:
        raise Validation('跟进状态不能使用保留编码')
    if params.keyword:
        pattern, escape = like_contains(params.keyword)
        filters.append(WechatConversation.name.like(pattern, escape=escape))
    if params.message_keyword is not None:
        if not params.message_keyword.strip():
            raise Validation('消息关键词不能为空')
        pattern, escape = like_contains(params.message_keyword)
        filters.append(select(WechatMessage.id)
            .outerjoin(WechatVoice, WechatVoice.message_id == WechatMessage.id)
            .outerjoin(WechatImage, WechatImage.message_id == WechatMessage.id)
            .where(
                WechatMessage.conversation_id == WechatConversation.id,
                or_(WechatMessage.content.like(pattern, escape=escape),
                    and_(WechatVoice.status == 'COMPLETE', WechatVoice.transcript.like(pattern, escape=escape)),
                    and_(WechatImage.status == 'COMPLETE', WechatImage.recognition_text.like(pattern, escape=escape))),
            ).exists())
    if params.last_message_from is not None:
        filters.append(_LAST_MESSAGE >= params.last_message_from)
    if params.last_message_to is not None:
        filters.append(_LAST_MESSAGE <= params.last_message_to)
    if params.kind:
        filters.append(WechatConversation.kind == params.kind)
    if params.owner_id is not None:
        filters.append(WechatConversation.owner_id == params.owner_id)
    relation = select(WechatConversationCustomer.id).where(WechatConversationCustomer.conversation_id == WechatConversation.id)
    if params.customer_id is not None:
        if PERM_CUSTOMER_READ not in user.permissions:
            raise PermissionDenied('缺少客户查看权限')
        get_customer(db, params.customer_id, user)
        filters.append(relation.where(WechatConversationCustomer.customer_id == params.customer_id).exists())
    if params.linked is not None:
        relation = relation.where(WechatConversationCustomer.customer_id.in_(visible_customer_ids(db, user)))
        filters.append(relation.exists() if params.linked else ~relation.exists())
    if params.business_type is not None:
        filters.append(cast(WechatAnalysis.lead_data['business_types'], JSONB).contains([params.business_type]))
    if params.intention is not None:
        filters.extend([WechatAnalysis.id.is_not(None), func.coalesce(WechatAnalysis.lead_data['intention'].as_string(), 'UNKNOWN') == params.intention])
    if params.followup_state == 'UNRECORDED':
        filters.append(WechatFollowup.id.is_(None))
    elif params.followup_state == 'UNSET':
        filters.extend([WechatFollowup.id.is_not(None), WechatFollowup.status_code.is_(None)])
    elif params.followup_state == 'SET':
        filters.extend([WechatFollowup.id.is_not(None), WechatFollowup.status_code.is_not(None)])
    if params.followup_status is not None:
        filters.append(WechatFollowup.status_code == params.followup_status)
    query = select(WechatConversation.id).select_from(WechatConversation)
    return _join_summaries(query.where(*filters), params, for_display=False)


def _join_summaries(query, params: ConversationFilters, *, for_display: bool):
    # 计数和批量选择只联接筛选需要的列，详情联接仅作用于分页后的会话。
    if for_display or params.business_type is not None or params.intention is not None:
        latest = (select(WechatAnalysis.id).where(WechatAnalysis.conversation_id == WechatConversation.id,
                  WechatAnalysis.status == 'COMPLETE', WechatAnalysis.kind == 'BATCH_SUMMARY')
                  .order_by(WechatAnalysis.id.desc()).limit(1).correlate(WechatConversation).scalar_subquery())
        query = query.outerjoin(WechatAnalysis, WechatAnalysis.id == latest)
    if for_display or params.followup_state or params.followup_status:
        latest_followup_id = (select(WechatFollowup.id).where(WechatFollowup.conversation_id == WechatConversation.id,
                              WechatFollowup.customer_id == params.customer_id).order_by(WechatFollowup.id.desc()).limit(1)
                              .correlate(WechatConversation).scalar_subquery())
        query = query.outerjoin(WechatFollowup, WechatFollowup.id == latest_followup_id)
    return query


def _can_manage(user: CurrentUser):
    return and_(
        PERM_WECHAT_MANAGE in user.permissions,
        or_(user.is_admin, WechatConversation.owner_id == user.id),
    )


def manageable_ids(db: Session, user: CurrentUser, params: ConversationFilters) -> list[int]:
    query = visible_conversation_ids(db, user, params).where(_can_manage(user))
    ids = db.scalars(query.order_by(WechatConversation.id.desc()).limit(MAX_BATCH_CONVERSATIONS + 1)).all()
    if len(ids) > MAX_BATCH_CONVERSATIONS:
        raise Validation(f"单次最多选择 {MAX_BATCH_CONVERSATIONS} 个可维护会话，请缩小筛选范围")
    return list(ids)


def conversation_page(db: Session, user: CurrentUser, params: ConversationPage) -> dict:
    filtered = visible_conversation_ids(db, user, params)
    # 仅在会话编号上统计和分页，分析、识别及跟进详情只装配当前页。
    page = (filtered.add_columns(func.count().over().label("total"))
            .order_by(WechatConversation.id.desc()).limit(params.limit).offset(params.offset).subquery())
    rows = _conversation_details(db, user, params, page)
    if not rows:
        total = db.scalar(filtered.with_only_columns(func.count())) if params.offset else 0
        return {"items": [], "total": total, "limit": params.limit, "offset": params.offset}
    return {"items": _conversation_items(db, user, rows), "total": rows[0].total,
            "limit": params.limit, "offset": params.offset}


def _conversation_details(db: Session, user: CurrentUser, params: ConversationPage, page):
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
    query = _join_summaries(
        select(WechatConversation.id).join(page, page.c.id == WechatConversation.id), params, for_display=True,
    )
    return db.execute(
        query.outerjoin(confirmed_table, confirmed_table.c.id == latest_confirmed).with_only_columns(
            WechatConversation, _can_manage(user), WechatAnalysis, _LAST_MESSAGE, uncovered, or_(updated_voice, updated_image),
            WechatFollowup, confirmed_table.c.id, confirmed_table.c.manual_summary,
            confirmed_table.c.updated_by, confirmed_table.c.updated_at, page.c.total,
        ).order_by(WechatConversation.id.desc())
    ).all()


def _conversation_items(db: Session, user: CurrentUser, rows) -> list[dict]:
    grouped: dict[int, list[int]] = {row.id: [] for row, *_ in rows}
    links = db.execute(
        select(WechatConversationCustomer.conversation_id, WechatConversationCustomer.customer_id)
        .where(WechatConversationCustomer.conversation_id.in_(grouped.keys()),
               WechatConversationCustomer.customer_id.in_(visible_customer_ids(db, user)))
    )
    for conversation_id, customer_id in links:
        grouped[conversation_id].append(customer_id)
    status_set = None
    if any(row.WechatFollowup and row.WechatFollowup.status_code for row in rows):
        status_set = db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_FOLLOWUP_STATUS_CODE))
    status_labels = {
        item.get("value"): item.get("label")
        for item in (status_set.options or []) if isinstance(item, dict)
    } if status_set else {}

    items = []
    for row, can_manage, analysis, last_at, has_new, updated, followup, confirmed_id, summary, actor, confirmed_at, _total in rows:
        lead = analysis.lead_data if analysis and isinstance(analysis.lead_data, dict) else {}
        items.append({
            "id": row.id, "source_id": row.source_id, "name": row.name, "kind": row.kind,
            "account": row.account, "owner_id": row.owner_id, "can_manage": can_manage,
            "can_followup": user.has(PERM_WECHAT_FOLLOWUP) and (user.is_admin or row.owner_id == user.id),
            "customer_ids": sorted(grouped[row.id]), "last_message_at": last_at,
            "latest_analysis": None if analysis is None else {
                "id": analysis.id, "summary": analysis.summary,
                "business_types": lead.get("business_types", []),
                "business_type_labels": lead.get("business_type_labels", {}),
                "intention": lead.get("intention", "UNKNOWN"),
                "demand": lead.get("demand"), "follow_up": lead.get("follow_up"),
                "evidence_ids": analysis.evidence_ids, "analyzed_at": analysis.created_at.isoformat(),
                "message_count": len(analysis.message_ids) if isinstance(analysis.message_ids, list) else 0,
                "has_new_messages": has_new, "has_updated_recognition": updated,
            },
            "latest_followup": None if followup is None else {
                "id": followup.id, "customer_id": followup.customer_id, "status_code": followup.status_code,
                "status_label": status_labels.get(followup.status_code, followup.status_label_snapshot),
                "created_at": followup.created_at.isoformat(),
            },
            "latest_manual_confirmation": None if confirmed_id is None else {
                "analysis_id": confirmed_id, "summary": summary, "confirmed_by": actor,
                "confirmed_at": confirmed_at.isoformat(),
                "is_latest_analysis": analysis is not None and analysis.id == confirmed_id,
            },
        })
    return items
