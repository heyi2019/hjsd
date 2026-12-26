"""订单详情中的参与方追加。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, PermissionDenied
from app.core.security import (
    CurrentUser, PERM_COUNTERPARTY_READ, PERM_CUSTOMER_READ,
    PERM_ORDER_LINK_COUNTERPARTY, PERM_ORDER_LINK_CUSTOMER,
)
from app.shared.audit import record_audit
from app.domain.parties import OrderCounterpartyRole, OrderCustomerRole
from app.domain.trade_models.order import Order
from app.business.orders.creation.create_roles.roles import add_counterparty_role, add_customer_role

from .schemas import ExecutionPartyEditItem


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
    for item in items:
        if item.order_id != target_order.id or target_order.account_id != account_id:
            raise NotFound("订单不存在")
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
