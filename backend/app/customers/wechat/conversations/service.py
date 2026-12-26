"""微信会话可见性和客户关联。"""
from sqlalchemy import delete, select
from sqlalchemy.orm import Session
from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.customers.profiles.customer_merge import assert_customer_usable
from app.domain.enums import AuditAction
from app.domain.wechat import WechatConversation, WechatConversationCustomer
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
