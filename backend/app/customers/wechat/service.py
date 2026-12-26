"""微信业务会话的同步和客户关联。"""
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.customers.wechat.schemas import ImportIn
from app.customers.wechat.sync_scope import SyncScopeError, validate_batch
from app.core.security import CurrentUser
from app.customers.profiles.customer_merge import assert_customer_usable
from app.domain.enums import AuditAction
from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatMessage
from app.shared.audit import record_audit
from app.shared.scope import visible_customer_ids, wechat_owner_ids


def get_conversation(db: Session, conversation_id: int, user: CurrentUser) -> WechatConversation:
    item = db.get(WechatConversation, conversation_id)
    owners = wechat_owner_ids(db, user)
    if item is None or (owners is not None and item.owner_id not in owners):
        raise NotFound("微信会话不存在")
    return item


def output(db: Session, item: WechatConversation, user: CurrentUser) -> dict:
    links = WechatConversationCustomer
    ids = db.scalars(select(links.customer_id).where(
        links.conversation_id == item.id, links.customer_id.in_(visible_customer_ids(db, user)),
    ).order_by(links.customer_id)).all()
    return {"id": item.id, "name": item.name, "kind": item.kind, "customer_ids": list(ids)}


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


def link_customers(db: Session, item: WechatConversation, customer_ids: list[int], expected_customer_ids: list[int], user: CurrentUser) -> None:
    if len(expected_customer_ids) != len(set(expected_customer_ids)):
        raise Conflict("客户关联已变化，请重新加载")
    if len(customer_ids) != len(set(customer_ids)):
        raise Validation("客户不可重复")
    # 与客户合并保持相同锁顺序：先锁客户，再锁会话，避免并发死锁或覆盖合并后的关联。
    for customer_id in sorted(customer_ids):
        assert_customer_usable(db, customer_id, user=user)
    db.scalar(select(WechatConversation).where(WechatConversation.id == item.id).with_for_update())
    # 客户端只持有可见部分的快照。按差集增删，未展示的关联不参加编辑。
    links = WechatConversationCustomer
    rows = db.execute(select(links.customer_id, links.customer_id.in_(visible_customer_ids(db, user)))
                      .where(links.conversation_id == item.id)).all()
    current = {cid for cid, visible in rows if visible}
    if current != set(expected_customer_ids):
        raise Conflict("客户关联已变化，请重新加载")
    selected = set(customer_ids)
    removed = current - selected
    if removed:
        db.execute(delete(links).where(links.conversation_id == item.id, links.customer_id.in_(removed)))
    db.add_all([links(conversation_id=item.id, customer_id=cid) for cid in sorted(selected - current)])
    db.flush()
    previous = {cid for cid, _ in rows}
    record_audit(db, action=AuditAction.WECHAT_CUSTOMER_LINK, entity_type="wechat_conversation",
                 entity_id=item.id, actor=user.username, before={"customer_ids": sorted(previous)},
                 after={"customer_ids": sorted((previous - removed) | selected)})
