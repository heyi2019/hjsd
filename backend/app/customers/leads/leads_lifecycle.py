"""客户需求转单与关闭。"""
from collections.abc import Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_LEAD_CONVERT, PERM_ORDER_READ
from app.domain.enums import AuditAction, CustomerStatus, EntityType, LeadStatus, OrderStatus
from app.domain.parties import CustomerLead, OrderCustomerRole
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.shared.audit import record_audit
from app.shared.forms.form_values import set_extra_values
from app.shared.operation_operators import upsert_operation_operators
from app.shared.scope import owner_scope_filter
from app.shared.forms.form_field_value import field_is_required, has_field_value

from ..profiles.customer_ops.queries import get_customer
from .leads_queries import get_lead, require_lead_customer_access


def _check_conversion_customer(session: Session, customer_id: int, user: CurrentUser | None) -> None:
    customer = get_customer(session, customer_id, user, for_update=True)
    if customer.status != CustomerStatus.ACTIVE.value:
        raise Validation("客户已拉黑或合并，不可转单")


def _conversion_order(session: Session, order_no: str, user: CurrentUser | None,
                      *, expected_order_id: int | None = None) -> Order:
    match = Order.order_no == order_no
    if expected_order_id is not None:
        match = match | (Order.id == expected_order_id)
    stmt = select(Order).where(match)
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    if scope is not None:
        stmt = stmt.where(scope)
    # 交接和导入撤回不能在核对与提交之间改变订单归属或删除订单。
    orders = session.scalars(stmt.order_by(Order.id).with_for_update(read=True)
                             .execution_options(populate_existing=True)).all()
    if expected_order_id is not None and not any(item.id == expected_order_id for item in orders):
        raise NotFound("原关联订单不可用，请重新核对")
    order = next((item for item in orders if item.order_no == order_no), None)
    if order is None:
        raise NotFound("订单不存在", details={"order_no": order_no})
    if order.status == OrderStatus.CANCELLED.value:
        raise Conflict("订单已取消，请重新选择有效订单")
    return order


def _confirm_customer(session: Session, lead_id: int, customer_id: int, order: Order,
                      confirmed_order_no: str | None, confirmed_customer_id: int | None, *, customer_changed: bool) -> bool:
    role_id = session.scalar(select(OrderCustomerRole.id).where(
        OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == customer_id,
    ).limit(1).with_for_update(read=True))
    if role_id is not None:
        return False
    # 旧版只确认订单号的请求仅对原客户有效。补录和更换必须另行核对客户。
    confirmed = confirmed_customer_id == customer_id or (not customer_changed and confirmed_customer_id is None)
    if (confirmed_order_no or "").strip().upper() != order.order_no or not confirmed:
        raise Conflict(f"订单 {order.order_no} 未关联此需求的客户，请核对后确认跨客户转单",
                       details={"requires_confirmation": True, "order_no": order.order_no,
                                "lead_id": lead_id, "customer_id": customer_id})
    return True


def reassign_lead_order(session: Session, lead: CustomerLead, *, order_no: str, expected_order_id: int,
                        previous_customer_id: int | None, confirmed_order_no: str | None = None,
                        confirmed_customer_id: int | None = None, actor: str, user: CurrentUser | None) -> None:
    """沿用编辑事务锁定的需求，同时复核客户和订单。"""
    if user is None or not user.has(PERM_LEAD_CONVERT):
        raise PermissionDenied("修改关联订单需要需求转单权限")
    if lead.status != LeadStatus.CONVERTED.value or lead.converted_order_id != expected_order_id:
        raise Conflict("转单状态或关联订单已变化，请重新加载")
    if lead.customer_id is None:
        raise Validation("请先补充需求客户")
    _check_conversion_customer(session, lead.customer_id, user)
    normalized = order_no.strip().upper()
    if not normalized:
        raise Validation("请选择系统内的订单")
    order = _conversion_order(session, normalized, user, expected_order_id=expected_order_id)
    cross_customer = _confirm_customer(session, lead.id, lead.customer_id, order, confirmed_order_no, confirmed_customer_id,
                                       customer_changed=lead.customer_id != previous_customer_id)
    if not cross_customer and order.id == lead.converted_order_id and lead.customer_id == previous_customer_id:
        return
    lead.converted_order_id = order.id
    lead.updated_by = actor
    session.flush()
    record_audit(session, action=AuditAction.LEAD_CONVERT, entity_type="lead", entity_id=lead.lead_no, actor=actor,
                 before={"converted_order_id": expected_order_id, "customer_id": previous_customer_id},
                 after={"converted_order_id": order.id, "converted_order_no": order.order_no,
                        "customer_id": lead.customer_id, "cross_customer_confirmed": cross_customer})


def convert_lead(
    session: Session,
    lead_id: int,
    *,
    order_no: str | None,
    confirmed_order_no: str | None = None,
    confirmed_customer_id: int | None = None,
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
    filled_customer_id = None
    if customer_id is not None:
        require_lead_customer_access(user)
        if lead.customer_id is not None and lead.customer_id != customer_id:
            raise Conflict("需求客户已变化，请刷新后重新核对")
        if lead.customer_id is None:
            filled_customer_id = customer_id
    target_customer_id = lead.customer_id or filled_customer_id
    if target_customer_id is not None:
        _check_conversion_customer(session, target_customer_id, user)
    order = _conversion_order(
        session, normalized_order_no, user, expected_order_id=lead.converted_order_id,
    ) if normalized_order_no else None
    cross_customer = False
    if order is not None and target_customer_id is not None:
        cross_customer = _confirm_customer(session, lead.id, target_customer_id, order,
                                           confirmed_order_no, confirmed_customer_id,
                                           customer_changed=filled_customer_id is not None)
    before_extras = {key: (lead.form_extra or {}).get(key) for key in (extra_values or {})}
    audit_before: dict[str, Any] = {}
    if order is not None and lead.converted_order_id is not None and lead.converted_order_id != order.id:
        audit_before["converted_order_id"] = lead.converted_order_id
    if before_extras:
        audit_before["extra_values"] = before_extras
    if filled_customer_id is not None:
        audit_before["filled_customer_id"] = None
    saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                     values=(extra_values or {}).items(), require_all=True, scope="LEADCONVERT",
                     context={"order_id": normalized_order_no or None, "order_no": normalized_order_no or None})
    lead.customer_id = target_customer_id
    if order is not None:
        lead.converted_order_id = order.id
    lead.pending_conversion = order is None or target_customer_id is None
    if not lead.pending_conversion:
        lead.status = LeadStatus.CONVERTED.value
    lead.updated_by = actor
    session.flush()
    audit_after: dict[str, Any] = {"status": lead.status}
    if lead.pending_conversion:
        audit_after["pending_conversion"] = True
    if order is not None:
        audit_after["order_no" if lead.pending_conversion else "converted_order_no"] = order.order_no
    if filled_customer_id is not None:
        audit_after["filled_customer_id"] = filled_customer_id
    if cross_customer:
        audit_after.update(cross_customer_confirmed=True, customer_id=lead.customer_id)
    if saved_extras:
        audit_after["extra_values"] = saved_extras
    record_audit(session, action=AuditAction.LEAD_CONVERT, entity_type="lead", entity_id=lead.lead_no,
                 actor=actor, before=audit_before or None, after=audit_after)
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
    before = {"extra_values": before_extras} if before_extras else {}
    if lead.pending_conversion and lead.converted_order_id is not None:
        if user is not None and not user.has_any((PERM_ORDER_READ, PERM_LEAD_CONVERT)):
            raise PermissionDenied("关闭待关联需求前需要核对原订单")
        stmt = select(Order.id).where(Order.id == lead.converted_order_id)
        if user is not None:
            scope = owner_scope_filter(Order.owner_id, user, session)
            if scope is not None:
                stmt = stmt.where(scope)
        if session.scalar(stmt.with_for_update(read=True)) is None:
            raise NotFound("原关联订单不可用，请重新核对")
        before.update(converted_order_id=lead.converted_order_id, pending_conversion=True)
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
        before=before or None,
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
