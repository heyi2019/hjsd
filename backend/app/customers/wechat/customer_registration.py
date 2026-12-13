"""按已授权私信的来源标识建档，识别到的窗口标题不参与匹配。"""
import re
from typing import Literal

from sqlalchemy import func, select
from sqlalchemy.exc import OperationalError

from app.core.errors import Conflict, NotFound, PermissionDenied, Validation
from app.core.security import PERM_CUSTOMER_CREATE, PERM_CUSTOMER_READ
from app.customers.profiles.customer_ops.writes import create_customer
from app.customers.wechat.service import link_customers
from app.domain.enums import AuditAction, CustomerStatus
from app.domain.foundation import AuditLog
from app.domain.options import OptionSet
from app.domain.parties import Customer
from app.domain.wechat import WechatConversation, WechatConversationCustomer, WechatMessage
from app.shared.fixed_option_codes import WECHAT_BATCH_ANALYSIS_SETTINGS_CODE

RegistrationMode = Literal['OFF', 'ALL', 'LOW', 'MEDIUM', 'HIGH']
LEVEL = {'LOW': 1, 'MEDIUM': 2, 'HIGH': 3}


def registration_mode(db):
    row = db.scalar(select(OptionSet).where(OptionSet.code == WECHAT_BATCH_ANALYSIS_SETTINGS_CODE))
    config = row.options[0] if row and row.options and isinstance(row.options[0], dict) else {}
    mode = config.get('registration_mode')
    return mode if mode in ('ALL', 'LOW', 'MEDIUM', 'HIGH') else 'OFF'


def eligible_contact(conversation, user):
    source = conversation.source_id
    if (conversation.kind != 'PRIVATE' or user.id != conversation.owner_id
            or not {PERM_CUSTOMER_CREATE, PERM_CUSTOMER_READ} <= user.permissions
            or not re.fullmatch(r'wxid_[a-zA-Z0-9]+', source)
            or re.sub(r'_[a-fA-F0-9]{4}$', '', conversation.account) == source
            or conversation.account == source):
        return False
    return True


def register_private_contact(db, conversation, user, summary=None, *, manual=False):
    if not eligible_contact(conversation, user):
        return
    mode = 'ALL' if manual else registration_mode(db)
    if mode == 'OFF':
        return
    intention = (summary.lead_data or {}).get('intention') if summary and summary.evidence_ids else None
    can_create = mode == 'ALL' or LEVEL.get(intention, 0) >= LEVEL[mode]
    try:
        with db.begin_nested():
            _register(db, conversation, user, can_create, manual)
    except (Validation, Conflict, NotFound, PermissionDenied):
        if manual:
            raise
        # 缺少表单必填项或权限变化时保留待关联会话，不能回滚已同步消息。
        return
    except OperationalError as exc:
        if getattr(exc.orig, 'sqlstate', None) != '55P03':
            raise


def _active_customer(db, customer_id, owner_id):
    """只沿同一员工的合并链匹配，遇到断链或循环时留待人工处理。"""
    visited = set()
    while customer_id and customer_id not in visited:
        visited.add(customer_id)
        customer = db.scalar(select(Customer).where(Customer.id == customer_id, Customer.owner_id == owner_id)
                             .with_for_update(nowait=True).execution_options(populate_existing=True))
        if customer is None or customer.status == CustomerStatus.ACTIVE.value:
            return customer
        if customer.status != CustomerStatus.MERGED.value:
            return None
        customer_id = customer.merged_into_id
    return None


def _register(db, conversation, user, can_create, manual):
    item = db.scalar(select(WechatConversation).where(WechatConversation.id == conversation.id)
                     .with_for_update().execution_options(populate_existing=True))
    name = item.name.strip()
    if db.scalar(select(WechatConversationCustomer.id).where(
            WechatConversationCustomer.conversation_id == item.id).limit(1)):
        return
    # 人工解除绑定后，不在下次同步时重新建档或恢复关联。
    if not manual and db.scalar(select(AuditLog.id).where(AuditLog.entity_type == 'wechat_conversation',
            AuditLog.entity_id == str(item.id), AuditLog.action == AuditAction.WECHAT_CUSTOMER_LINK.value).limit(1)):
        return
    if not db.scalar(select(WechatMessage.id).where(WechatMessage.conversation_id == item.id,
                                                     WechatMessage.sender == item.source_id).limit(1)):
        return
    # 同一员工的多个来源账号可能同时同步同一好友。
    db.execute(select(func.pg_advisory_xact_lock(func.hashtext(f'wechat-customer:{user.id}'))))
    # 人工关联的客户可能没有填写微信号，换号时优先核对历史私信绑定。
    linked = set(db.scalars(select(WechatConversationCustomer.customer_id)
        .join(WechatConversation, WechatConversation.id == WechatConversationCustomer.conversation_id)
        .where(WechatConversation.owner_id == user.id, WechatConversation.kind == 'PRIVATE',
               WechatConversation.source_id == item.source_id).distinct()))
    linked.update(db.scalars(select(Customer.id).where(Customer.owner_id == user.id,
                                                       Customer.wechat == item.source_id)))
    if linked:
        customer = None
        for customer_id in sorted(linked):
            candidate = _active_customer(db, customer_id, user.id)
            if candidate is None or (customer is not None and customer.id != candidate.id):
                return
            customer = candidate
    else:
        if not can_create or not name or len(name) > 128 or name.startswith('wxid_'):
            return
        if db.scalar(select(Customer.id).where(
                (Customer.owner_id == user.id) | Customer.owner_id.is_(None),
                (func.lower(func.trim(Customer.display_name)) == name.lower()) |
                (Customer.wechat == item.source_id)).limit(1)):
            return
        customer = create_customer(db, display_name=name, actor=user.username, wechat=item.source_id,
                                   owner_id=user.id, source='微信', tags=['微信'])
    link_customers(db, item, [customer.id], [], user)
