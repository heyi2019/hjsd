"""微信助手只读客户候选。UID 不参与姓名和联系方式的模糊检索。"""
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.like_pattern import like_contains
from app.core.security import CurrentUser
from app.customers.profiles.customer_schemas import CustomerOptionOut
from app.customers.shared.wechat_contact_identity import is_contact_uid, is_wechat_uid
from app.domain.enums import CustomerStatus
from app.domain.parties import Customer
from app.domain.wechat import WechatConversation, WechatConversationCustomer
from app.shared.scope import owner_scope_filter


def linked_private_customer_ids(owner_id: int, uid: str):
    """保留人工关联的私信，即使客户档案未填写微信号。"""
    return (select(WechatConversationCustomer.customer_id)
            .join(WechatConversation, WechatConversation.id == WechatConversationCustomer.conversation_id)
            .where(WechatConversation.owner_id == owner_id, WechatConversation.kind == "PRIVATE",
                   WechatConversation.source_id == uid).distinct())


def customer_options(db: Session, user: CurrentUser, keyword: str, *, owner_id: int) -> list[CustomerOptionOut]:
    stmt = select(Customer.id, Customer.customer_no, Customer.display_name).where(
        Customer.status == CustomerStatus.ACTIVE.value)
    scope = owner_scope_filter(Customer.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    if is_wechat_uid(keyword):
        if not user.can_read_customer_contacts():
            return []
        # 无会话时也要排除已知的本人账号，账号目录可以包含设备后缀。
        accounts = db.scalars(select(WechatConversation.account).where(
            WechatConversation.owner_id == owner_id,
            WechatConversation.account.startswith(keyword, autoescape=True)).distinct())
        if any(not is_contact_uid(account, keyword) for account in accounts):
            return []
        stmt = stmt.where(or_(Customer.wechat == keyword,
                              Customer.id.in_(linked_private_customer_ids(owner_id, keyword))))
    else:
        pattern, escape = like_contains(keyword)
        stmt = stmt.where(or_(Customer.display_name.like(pattern, escape=escape),
                              Customer.customer_no.like(pattern, escape=escape)))
        stmt = stmt.order_by((Customer.customer_no == keyword).desc(), (Customer.display_name == keyword).desc())
    return [CustomerOptionOut.model_validate(row) for row in db.execute(stmt.order_by(Customer.id.desc()).limit(20))]
