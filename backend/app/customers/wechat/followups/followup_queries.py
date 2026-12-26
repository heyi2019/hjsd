from sqlalchemy import func, literal, select
from sqlalchemy.orm import Session

from app.customers.shared.merged_sources import visible_merged_customers

from app.customers.wechat.conversations.conversation_queries import visible_conversation_ids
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


def latest_followup(db: Session, conversation_id: int, customer_id: int | None) -> WechatFollowup | None:
    return db.scalar(select(WechatFollowup).where(WechatFollowup.conversation_id == conversation_id,
        WechatFollowup.customer_id == customer_id).order_by(WechatFollowup.id.desc()).limit(1))


def conversation_followup_page(db: Session, conversation_id: int, customer_id: int | None, user,
                               offset: int, limit: int) -> tuple[list[WechatFollowup], int, WechatFollowup | None]:
    target = (WechatFollowup.customer_id.is_(None) if customer_id is None else
              WechatFollowup.customer_id.in_(visible_merged_customers(db, customer_id, user)))
    filters = (WechatFollowup.conversation_id == conversation_id, target)
    # 多取一条区分恰好满页和仍有后页，末页直接推算总数。
    stmt = select(WechatFollowup).where(*filters).order_by(WechatFollowup.id.desc())
    rows = list(db.scalars(stmt.offset(offset).limit(limit + 1)))
    has_more = len(rows) > limit
    if has_more or (offset and not rows):
        total = db.scalar(select(func.count()).select_from(WechatFollowup).where(*filters)) or 0
    else:
        total = offset + len(rows)

    # 合并来源仅用于历史展示。首页按编号倒序，首条属于当前对象的记录才是写入版本。
    latest = None
    if not offset:
        latest = next((row for row in rows if row.customer_id == customer_id), None)
    if offset or (latest is None and has_more):
        latest = latest_followup(db, conversation_id, customer_id)
    return rows[:limit], total, latest
