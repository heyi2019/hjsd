"""订单详情中的参与方增删。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, PermissionDenied
from app.core.security import (
    CurrentUser, PERM_COUNTERPARTY_READ, PERM_CUSTOMER_READ,
    PERM_ORDER_LINK_COUNTERPARTY, PERM_ORDER_LINK_CUSTOMER,
)
from app.shared.audit import record_audit
from app.domain.enums import LeadStatus
from app.domain.parties import CustomerLead, OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.order import Order
from app.business.orders.creation.create_roles.roles import add_counterparty_role, add_customer_role

from .schemas import ExecutionPartyEditItem


def _check_converted_customers(db: Session, order_id: int, items: list[ExecutionPartyEditItem]) -> None:
    """调用方已锁订单，与转单互斥。按整批修改后的角色判断，允许同客户更换角色。"""
    removed = {item.entity_id for item in items if item.entity_type == "customer" and item.operation == "remove"}
    if not removed:
        return
    converted = select(CustomerLead.customer_id).where(
        CustomerLead.status == LeadStatus.CONVERTED.value, CustomerLead.converted_order_id == order_id,
        CustomerLead.customer_id.in_(removed),
    )
    roles = set(db.execute(select(OrderCustomerRole.customer_id, OrderCustomerRole.role).where(
        OrderCustomerRole.order_id == order_id, OrderCustomerRole.customer_id.in_(converted),
    )))
    protected = {customer_id for customer_id, _ in roles}
    for item in items:
        if item.entity_type == "customer" and item.entity_id in protected:
            change = roles.discard if item.operation == "remove" else roles.add
            change((item.entity_id, item.role))
    if protected - {customer_id for customer_id, _ in roles}:
        raise Conflict("该客户已关联转单需求，请先在客户需求池核对并调整关联，再移除客户")


def apply_party_edits(
    db: Session,
    account_id: int,
    target_order: Order,
    items: list[ExecutionPartyEditItem],
    user: CurrentUser,
) -> None:
    # 一次保存可同时增删两类参与方，先核对整批授权，再修改关联。
    kinds = {item.entity_type for item in items}
    if "customer" in kinds and not (user.has(PERM_ORDER_LINK_CUSTOMER) and user.has(PERM_CUSTOMER_READ)):
        raise PermissionDenied("修改订单客户需要补关联订单客户和查看客户权限")
    if "counterparty" in kinds and not (user.has(PERM_ORDER_LINK_COUNTERPARTY) and user.has(PERM_COUNTERPARTY_READ)):
        raise PermissionDenied("修改订单合作方需要补关联订单供货方和查看合作方权限")
    if any(item.order_id != target_order.id or target_order.account_id != account_id for item in items):
        raise NotFound("订单不存在")
    _check_converted_customers(db, target_order.id, items)
    for item in items:
        order = target_order
        if item.operation == "remove":
            model = OrderCustomerRole if item.entity_type == "customer" else OrderCounterpartyRole
            key = "customer_id" if item.entity_type == "customer" else "counterparty_id"
            role = db.scalar(select(model).where(model.order_id == order.id, getattr(model, key) == item.entity_id, model.role == item.role).with_for_update())
            if role is not None:
                db.delete(role)
                record_audit(db, action="ORDER_UPDATE", entity_type="order_participant", entity_id=order.order_no,
                             actor=user.username, before={"entity_type": item.entity_type, "entity_id": item.entity_id, "role": item.role})
            continue
        if item.entity_type == "customer":
            add_customer_role(db, order.id, item.entity_id, item.role, actor=user.username, user=user)
        else:
            add_counterparty_role(db, order.id, item.entity_id, item.role, actor=user.username, user=user)
