"""customers.customer_merge：重复候选、客户合并与参与方可用性校验。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.input_validation import required_text
from app.core.write_revision import check_revision
from app.customers.shared.party_fields import to_customer_out
from app.customers.profiles.customer_schemas import CustomerOut
from app.shared.audit import record_audit
from app.core.errors import ErrorCode, Validation
from app.customers.shared.merge_locks import lock_merge_roles, lock_merge_rows
from app.core.security import CurrentUser
from app.shared.scope import owner_scope_filter
from app.domain.enums import AuditAction, CustomerStatus
from app.domain.parties import Customer, CustomerLead, OrderCustomerRole
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.wechat import WechatConversation, WechatConversationCustomer


from app.customers.profiles.customer_ops.queries import get_customer

def duplicate_candidates(
    session: Session,
    *,
    phone: str | None = None,
    wechat: str | None = None,
    qq: str | None = None,
    exclude_customer_id: int | None = None,
    user: CurrentUser | None = None,
) -> list[dict[str, Any]]:
    contacts: list[tuple[str, str, Any]] = []
    for label, value, column in (
        ("phone", phone, Customer.phone),
        ("wechat", wechat, Customer.wechat),
        ("qq", qq, Customer.qq),
    ):
        if value is None:
            continue
        if not isinstance(value, str):
            raise Validation(
                "联系方式必须为文本", details={"field": label}
            )
        normalized = value.strip()
        if normalized:
            contacts.append((label, normalized, column))
    conditions = [column == value for _label, value, column in contacts]
    if not conditions:
        return []

    # 已合并客户不作为重复候选：其资料已并入目标客户，列为候选只会制造噪音
    # （合并目标侧另有「必须 ACTIVE」拦截，但候选列表应从源头排除）。
    stmt = select(Customer).where(
        or_(*conditions), Customer.status != CustomerStatus.MERGED.value
    )
    if user is not None:
        scope = owner_scope_filter(Customer.owner_id, user, session)
        if scope is not None:
            stmt = stmt.where(scope)
    rows = session.scalars(stmt).all()
    candidates: list[dict[str, Any]] = []
    for customer in rows:
        if exclude_customer_id is not None and customer.id == exclude_customer_id:
            continue
        matched = [
            label
            for label, value, _column in contacts
            if getattr(customer, label) == value
        ]
        if matched:
            candidates.append(
                {
                    "customer_id": customer.id,
                    "customer_no": customer.customer_no,
                    "display_name": customer.display_name,
                    "matched_on": matched,
                }
            )
    return candidates


def merge_customers(
    session: Session,
    *,
    source_customer_id: int,
    target_customer_id: int,
    reason: str,
    actor: str,
    user: CurrentUser | None = None,
    expected_revisions: tuple[str, str] | None = None,
) -> Customer:
    normalized_reason = required_text(
        reason,
        field="reason",
        message="客户合并必须填写原因",
    )
    source = get_customer(session, source_customer_id, user)
    target = get_customer(session, target_customer_id, user)
    if source.id == target.id:
        raise Validation("来源与目标不能是同一客户", code=ErrorCode.MERGE_TARGET_INVALID)
    # 合并、客户资料变更和新关联写入共享客户行锁；按编号顺序锁定避免相反方向合并死锁。
    # 换绑先锁需求再锁原客户。先检查现有需求，避免在客户锁上等候未提交的换绑。
    # 新增需求仍等待客户锁释放，拿锁后再完整查询一次，包含刚提交的新记录。
    lock_merge_rows(session, select(CustomerLead.id).where(
        CustomerLead.customer_id == source.id).order_by(CustomerLead.id), "需求")
    session.scalars(
        select(Customer).where(Customer.id.in_((source.id, target.id)))
        .order_by(Customer.id).with_for_update().execution_options(populate_existing=True)
    ).all()
    source = get_customer(session, source_customer_id, user)
    target = get_customer(session, target_customer_id, user)
    if expected_revisions is not None:
        for item, expected, label in zip((source, target), expected_revisions, ("来源客户资料", "目标客户资料"), strict=True):
            check_revision(expected, CustomerOut.model_validate(to_customer_out(item)).revision, label)
    if target.status != CustomerStatus.ACTIVE.value:
        raise Validation(
            "目标客户必须为 ACTIVE",
            code=ErrorCode.MERGE_TARGET_INVALID,
            details={"target_customer_no": target.customer_no, "status": target.status},
        )
    if source.status == CustomerStatus.DISABLED.value:
        raise Validation("已拉黑客户不可合并，请先解除拉黑", code=ErrorCode.MERGE_TARGET_INVALID)
    if source.status == CustomerStatus.MERGED.value:
        raise Validation(
            "来源客户已合并",
            code=ErrorCode.MERGE_TARGET_INVALID,
            details={"source_customer_no": source.customer_no},
        )

    leads = lock_merge_rows(
        session, select(CustomerLead).where(CustomerLead.customer_id == source.id).order_by(CustomerLead.id), "需求",
    )
    deposits = lock_merge_rows(
        session, select(Deposit).where(Deposit.customer_id == source.id).order_by(Deposit.id), "押金",
    )
    roles, existing_roles = lock_merge_roles(session, OrderCustomerRole, source.id, target.id)
    migrated = 0
    for role in roles:
        if (role.order_id, role.role) in existing_roles:
            session.delete(role)
            continue
        role.customer_id = target.id
        migrated += 1

    for lead in leads:
        lead.customer_id = target.id
        lead.updated_by = actor

    for deposit in deposits:
        deposit.customer_id = target.id
        deposit.updated_by = actor

    # 客户行已按编号加锁；关联写入按同一顺序先锁客户、再锁会话。
    conversation_ids = sorted(session.scalars(select(WechatConversationCustomer.conversation_id).where(
        WechatConversationCustomer.customer_id == source.id
    )).all())
    migrated_wechat = deduplicated_wechat = 0
    if conversation_ids:
        session.scalars(select(WechatConversation).where(WechatConversation.id.in_(conversation_ids))
                        .order_by(WechatConversation.id).with_for_update()).all()
        grouped: dict[int, list[WechatConversationCustomer]] = {}
        for link in session.scalars(select(WechatConversationCustomer).where(
            WechatConversationCustomer.conversation_id.in_(conversation_ids)
        )):
            grouped.setdefault(link.conversation_id, []).append(link)
        for conversation_id in conversation_ids:
            links = grouped.get(conversation_id, [])
            source_link = next((link for link in links if link.customer_id == source.id), None)
            if source_link is None:
                continue
            before_ids = sorted(link.customer_id for link in links)
            if target.id in before_ids:
                session.delete(source_link)
                deduplicated_wechat += 1
            else:
                source_link.customer_id = target.id
            after_ids = sorted((set(before_ids) - {source.id}) | {target.id})
            record_audit(session, action=AuditAction.WECHAT_CUSTOMER_LINK, entity_type="wechat_conversation",
                         entity_id=conversation_id, actor=actor, before={"customer_ids": before_ids},
                         after={"customer_ids": after_ids}, reason="客户合并")
            migrated_wechat += 1
        session.flush()

    # 扩展字段是客户资料的一部分：目标已有的键保留目标值，目标缺失的键复制一份；
    # 来源行不删除（仅置 MERGED），保证合并前的历史值仍可审计。
    source_extras = dict(source.form_extra or {})
    merged_extras = dict(target.form_extra or {})
    migrated_extras = 0
    for field_key, value in source_extras.items():
        if field_key in merged_extras:
            continue
        merged_extras[field_key] = value
        migrated_extras += 1
    if migrated_extras:
        target.form_extra = merged_extras
        target.updated_by = actor

    before = {"status": source.status, "merged_into_id": source.merged_into_id}
    source.status = CustomerStatus.MERGED.value
    source.merged_into_id = target.id
    source.merged_reason = normalized_reason
    source.updated_by = actor
    session.flush()

    record_audit(
        session,
        action=AuditAction.CUSTOMER_MERGE,
        entity_type="customer",
        entity_id=source.customer_no,
        actor=actor,
        before=before,
        after={
            "status": source.status,
            "merged_into": target.customer_no,
            "migrated_roles": migrated,
            "migrated_extra_values": migrated_extras,
            "migrated_leads": len(leads),
            "migrated_deposits": len(deposits),
            "migrated_wechat_conversations": migrated_wechat,
            "deduplicated_wechat_conversations": deduplicated_wechat,
        },
        reason=normalized_reason,
    )
    return target


def assert_customer_usable(
    session: Session, customer_id: int, *, user: CurrentUser | None = None
) -> Customer:
    """新订单参与方校验：停用/已合并一律拒绝（CUS-01-04、A11）。"""
    customer = get_customer(session, customer_id, user, key_share=True)
    if customer.status != CustomerStatus.ACTIVE.value:
        raise Validation(
            f"客户 {customer.customer_no} 状态为 {customer.status}，不可作为新订单参与方",
            code=ErrorCode.CUSTOMER_DISABLED,
            details={"customer_no": customer.customer_no, "status": customer.status},
        )
    return customer
