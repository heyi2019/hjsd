from sqlalchemy import literal, select

from app.customers.wechat.conversation_queries import visible_conversation_ids
from app.customers.wechat.schemas import ConversationFilters
from app.domain.wechat import WechatFollowup


def wechat_output(item: WechatFollowup) -> dict:
    return {'id':item.id, 'conversation_id':item.conversation_id, 'customer_id':item.customer_id,
            'status_code':item.status_code, 'status_label':item.status_label_snapshot, 'note':item.note,
            'created_by':item.created_by, 'created_at':item.created_at.isoformat()}


def wechat_history_query(db, customer_ids, user):
    visible = visible_conversation_ids(db, user, ConversationFilters())
    return select(WechatFollowup.id.label("id"), WechatFollowup.created_at.label("at"),
                          literal(0).label("is_lead"), WechatFollowup.customer_id.label("source_id")).where(
                          WechatFollowup.customer_id.in_(customer_ids),
                          WechatFollowup.conversation_id.in_(visible))
