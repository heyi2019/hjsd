"""需求池单条及列表输出装配。"""
from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_LEAD_CONVERT, PERM_ORDER_READ
from app.customers.leads.lead_schemas import LeadOperationOperatorOut, LeadOut
from app.domain.enums import CustomerStatus, OrderStatus
from app.domain.foundation import AuditLog, BusinessOperationOperator
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.domain.parties import Customer, CustomerLead
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.scope import owner_scope_filter
from app.shared.user_identity import actor_display_names


def _latest_followups(db: Session, items: Sequence[CustomerLead]) -> dict[str, int]:
    """只记内容也改变需求版本。整页按需求一次取最新跟进编号，兼容同秒多次登记。"""
    if not items:
        return {}
    return dict(db.execute(select(AuditLog.entity_id, func.max(AuditLog.id)).where(
        AuditLog.entity_type == "lead_followup", AuditLog.action == "LEAD_FOLLOWUP",
        AuditLog.entity_id.in_([str(item.id) for item in items]),
    ).group_by(AuditLog.entity_id)).all())


def _visible_orders(db: Session, items: Sequence[CustomerLead], user: CurrentUser | None) -> dict[int, tuple[str, bool]]:
    order_ids = {item.converted_order_id for item in items if item.converted_order_id is not None}
    if not order_ids or user is None or not user.has_any((PERM_ORDER_READ, PERM_LEAD_CONVERT)):
        return {}
    stmt = select(Order.id, Order.order_no, Order.status == OrderStatus.CANCELLED.value).where(Order.id.in_(order_ids))
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return {key: (number, cancelled) for key, number, cancelled in db.execute(stmt)}


def _lead_output(
    db: Session,
    item: CustomerLead,
    *,
    user: CurrentUser | None = None,
    visible_orders: dict[int, tuple[str, bool]] | None = None,
    customer_display_name: str | None = None,
    customer_disabled: bool = False,
    operation_operators: list[BusinessOperationOperator] | None = None,
    followup_names: dict[int, str] | None = None,
    creator_names: dict[str, str] | None = None,
    latest_followups: dict[str, int] | None = None,
) -> LeadOut:
    if latest_followups is None:
        latest_followups = _latest_followups(db, [item])
    if visible_orders is None:
        visible_orders = _visible_orders(db, [item], user)
    order_no, cancelled = visible_orders.get(item.converted_order_id, (None, None))
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    if customer_display_name is None:
        customer = db.get(Customer, item.customer_id) if item.customer_id is not None else None
        customer_display_name = customer.display_name if customer else ""
        customer_disabled = bool(customer and customer.status != CustomerStatus.ACTIVE.value)
    if operation_operators is None:
        operators = list_operation_operators_bulk(
            db,
            entity_type="lead",
            entity_ids=[item.lead_no],
        ).get(item.lead_no, [])
    else:
        operators = operation_operators
    if followup_names is None:
        employee = db.get(User, item.followup_user_id) if item.followup_user_id else None
        followup_names = {employee.id: employee.display_name} if employee else {}
    output = LeadOut.model_validate({
        **item.__dict__,
        "last_followup_id": latest_followups.get(str(item.id)),
        "revision_order_id": item.converted_order_id,
        "converted_order_id": item.converted_order_id if order_no else None,
        "customer_disabled": customer_disabled,
        "can_correct_customer": bool(customer_disabled and user and user.is_admin and item.status == "OPEN"),
        "pending_order_hidden": bool(item.pending_conversion and item.converted_order_id and not order_no),
        "converted_order_no": order_no,
        "converted_order_cancelled": cancelled,
        "followup_user_name": followup_names.get(item.followup_user_id),
        "creator_display_name": creator_names.get(item.created_by, item.created_by),
        "customer_display_name": customer_display_name,
        "extra_values": dict(item.form_extra or {}),
        "operation_operators": [
            LeadOperationOperatorOut.model_validate(row)
            for row in operators
        ],
    })
    return output


def _lead_outputs(db: Session, items: Sequence[CustomerLead], user: CurrentUser) -> list[LeadOut]:
    latest_followups = _latest_followups(db, items)
    visible_orders = _visible_orders(db, items, user)
    creator_names = actor_display_names(db, [item.created_by for item in items if item.created_by])
    employee_ids = {item.followup_user_id for item in items if item.followup_user_id}
    followup_names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(employee_ids))).all()) if employee_ids else {}
    customer_ids = {item.customer_id for item in items}
    customers = {key: (name, status != CustomerStatus.ACTIVE.value) for key, name, status in db.execute(
        select(Customer.id, Customer.display_name, Customer.status).where(Customer.id.in_(customer_ids))
    )} if customer_ids else {}
    operators = list_operation_operators_bulk(
        db,
        entity_type="lead",
        entity_ids=[item.lead_no for item in items],
    )
    return [
        _lead_output(
            db,
            item,
            user=user,
            visible_orders=visible_orders,
            customer_display_name=customers.get(item.customer_id, ("", False))[0],
            customer_disabled=customers.get(item.customer_id, ("", False))[1],
            operation_operators=operators.get(item.lead_no, []),
            creator_names=creator_names,
            latest_followups=latest_followups,
            followup_names=followup_names,
        )
        for item in items
    ]
