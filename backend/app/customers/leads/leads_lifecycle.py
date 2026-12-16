"""客户需求转单与关闭。"""
from collections.abc import Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, EntityType, LeadStatus
from app.domain.parties import CustomerLead, OrderCustomerRole
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.shared.audit import record_audit
from app.shared.forms.form_values import set_extra_values
from app.shared.operation_operators import upsert_operation_operators
from app.shared.scope import owner_scope_filter
from app.shared.forms.form_field_value import field_is_required, has_field_value

from ..profiles.customer_merge import assert_customer_usable
from .leads_queries import get_lead


def reassign_lead_order(session: Session, lead_id: int, *, order_no: str, expected_order_id: int,
                        confirmed_order_no: str | None = None, actor: str, user: CurrentUser) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.CONVERTED.value or lead.converted_order_id != expected_order_id:
        raise Conflict("转单状态或关联订单已变化，请重新加载")
    normalized = order_no.strip().upper()
    if not normalized:
        raise Validation("请选择系统内的订单")
    stmt = select(Order).where(Order.order_no == normalized)
    scope = owner_scope_filter(Order.owner_id, user, session)
    if scope is not None:
        stmt = stmt.where(scope)
    order = session.scalar(stmt.with_for_update(read=True, key_share=True).execution_options(populate_existing=True))
    if order is None:
        raise NotFound("订单不存在", details={"order_no": normalized})
    role_id = session.scalar(select(OrderCustomerRole.id).where(
        OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == lead.customer_id,
    ).limit(1).with_for_update(read=True))
    cross_customer = role_id is None
    if cross_customer and (confirmed_order_no or "").strip().upper() != order.order_no:
        raise Conflict(f"订单 {order.order_no} 未关联此需求的客户，请核对后确认跨客户转单",
                       details={"requires_confirmation": True, "order_no": order.order_no, "lead_id": lead.id})
    if order.id == lead.converted_order_id:
        return lead
    previous_id = lead.converted_order_id
    lead.converted_order_id = order.id
    lead.updated_by = actor
    session.flush()
    record_audit(session, action=AuditAction.LEAD_CONVERT, entity_type="lead", entity_id=lead.lead_no, actor=actor,
                 before={"converted_order_id": previous_id},
                 after={"converted_order_id": order.id, "converted_order_no": order.order_no,
                        "customer_id": lead.customer_id, "cross_customer_confirmed": cross_customer})
    return lead


def convert_lead(
    session: Session,
    lead_id: int,
    *,
    order_no: str | None,
    confirmed_order_no: str | None = None,
    customer_id: int | None = None,
    actor: str,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        raise Conflict("只有 OPEN 需求可以转单", details={"lead_no": lead.lead_no})
    normalized_order_no = (order_no or "").strip().upper()
    definition = session.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "LEADCONVERT", OrderFormField.field_key == "order_id",
    ))
    required = definition is None or (definition.is_active and field_is_required(definition, {**(extra_values or {}), "order_id": normalized_order_no}))
    if required and not normalized_order_no:
        raise Validation("订单编号不能为空", details={"field": "order_no"})
    if not normalized_order_no:
        saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                         values=(extra_values or {}).items(), require_all=True, scope="LEADCONVERT",
                         context={"order_id": None, "order_no": None})
        lead.pending_conversion = True
        lead.updated_by = actor
        session.flush()
        record_audit(session, action=AuditAction.LEAD_CONVERT, entity_type="lead", entity_id=lead.lead_no,
                     actor=actor, after={"status": lead.status, "pending_conversion": True,
                                         **({"extra_values": saved_extras} if saved_extras else {})})
        upsert_operation_operators(session, entity_type="lead", entity_id=lead.lead_no,
                                   operation_key="CONVERT", actor=actor, operator_user_ids=operator_user_ids)
        return lead
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    stmt = select(Order).where(Order.order_no == normalized_order_no)
    if scope is not None:
        stmt = stmt.where(scope)
    # 导入撤回先锁订单再检查外部引用；转单持有引用锁至提交，避免关联被并发撤回清空。
    order = session.scalar(stmt.with_for_update(read=True, key_share=True).execution_options(populate_existing=True))
    if order is None:
        raise NotFound("订单不存在", details={"order_no": normalized_order_no})
    if lead.customer_id is None:
        # 缺客户的需求无法完成转单。转单弹窗提供客户补录：本次带上 customer_id 时
        # 先校验并补齐客户，再继续走正常转单；否则维持原「待关联客户」挂起行为。
        if customer_id is None:
            saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                             values=(extra_values or {}).items(), require_all=True, scope="LEADCONVERT",
                             context={"order_id": normalized_order_no, "order_no": normalized_order_no})
            lead.converted_order_id = order.id
            lead.pending_conversion = True
            lead.updated_by = actor
            session.flush()
            record_audit(session, action=AuditAction.LEAD_CONVERT, entity_type="lead", entity_id=lead.lead_no,
                         actor=actor, after={"status": lead.status, "pending_conversion": True, "order_no": order.order_no,
                                             **({"extra_values": saved_extras} if saved_extras else {})})
            upsert_operation_operators(session, entity_type="lead", entity_id=lead.lead_no,
                                       operation_key="CONVERT", actor=actor, operator_user_ids=operator_user_ids)
            return lead
        filled_customer = assert_customer_usable(session, customer_id, user=user)
        lead.customer_id = filled_customer.id
    else:
        filled_customer = None
    role_id = session.scalar(select(OrderCustomerRole.id).where(
        OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == lead.customer_id,
    ).limit(1).with_for_update(read=True))
    cross_customer = role_id is None
    if cross_customer and (confirmed_order_no or "").strip().upper() != order.order_no:
        raise Conflict(
            f"订单 {order.order_no} 未关联此需求的客户，请核对后确认跨客户转单",
            details={"requires_confirmation": True, "order_no": order.order_no, "lead_id": lead.id},
        )
    before_extras = {key: (lead.form_extra or {}).get(key) for key in (extra_values or {})}
    audit_before: dict[str, Any] = {}
    if before_extras:
        audit_before["extra_values"] = before_extras
    if filled_customer is not None:
        audit_before["filled_customer_id"] = None
    saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                     values=(extra_values or {}).items(), require_all=True, scope="LEADCONVERT",
                     context={"order_id": normalized_order_no, "order_no": normalized_order_no})
    lead.status = LeadStatus.CONVERTED.value
    lead.pending_conversion = False
    lead.converted_order_id = order.id
    lead.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.LEAD_CONVERT,
        entity_type="lead",
        entity_id=lead.lead_no,
        actor=actor,
        before=audit_before or None,
        after={"status": lead.status, "converted_order_no": order.order_no,
               **({"filled_customer_id": lead.customer_id} if filled_customer is not None else {}),
               **({"cross_customer_confirmed": True, "customer_id": lead.customer_id} if cross_customer else {}),
               **({"extra_values": saved_extras} if saved_extras else {})},
    )
    upsert_operation_operators(
        session,
        entity_type="lead",
        entity_id=lead.lead_no,
        operation_key="CONVERT",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return lead


def close_lead(
    session: Session,
    lead_id: int,
    *,
    reason: str | None,
    actor: str,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        raise Conflict("只有 OPEN 需求可以关闭", details={"lead_no": lead.lead_no})
    normalized = reason.strip() or None if reason is not None else None
    definition = session.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "LEADCLOSE", OrderFormField.field_key == "reason",
    ))
    required = definition is None or (definition.is_active and field_is_required(definition, {**(extra_values or {}), "reason": normalized}))
    if required and not has_field_value(normalized):
        raise Validation("关闭需求必须填写原因", details={"field": "reason"})
    before_extras = {key: (lead.form_extra or {}).get(key) for key in (extra_values or {})}
    saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                     values=(extra_values or {}).items(), require_all=True, scope="LEADCLOSE",
                     context={"reason": normalized})
    lead.status = LeadStatus.CLOSED.value
    if lead.pending_conversion:
        lead.converted_order_id = None
    lead.pending_conversion = False
    lead.closed_reason = normalized
    lead.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.LEAD_CLOSE,
        entity_type="lead",
        entity_id=lead.lead_no,
        actor=actor,
        before={"extra_values": before_extras} if before_extras else None,
        after={"status": lead.status, **({"extra_values": saved_extras} if saved_extras else {})},
        reason=normalized,
    )
    upsert_operation_operators(
        session,
        entity_type="lead",
        entity_id=lead.lead_no,
        operation_key="CLOSE",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return lead
