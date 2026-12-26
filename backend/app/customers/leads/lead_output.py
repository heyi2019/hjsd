"""需求池单条及列表输出装配。"""
from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.security import CurrentUser, PERM_LEAD_CONVERT, PERM_ORDER_READ
from app.customers.leads.lead_schemas import LeadOperationOperatorOut, LeadOut
from app.domain.foundation import BusinessOperationOperator
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.domain.parties import Customer, CustomerLead
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.scope import owner_scope_filter
from app.shared.user_identity import actor_display_names


def _visible_order_numbers(db: Session, items: Sequence[CustomerLead], user: CurrentUser | None) -> dict[int, str]:
    order_ids = {item.converted_order_id for item in items if item.converted_order_id is not None}
    if not order_ids or user is None or not user.has_any((PERM_ORDER_READ, PERM_LEAD_CONVERT)):
        return {}
    stmt = select(Order.id, Order.order_no).where(Order.id.in_(order_ids))
    scope = owner_scope_filter(Order.owner_id, user, db)
    if scope is not None:
        stmt = stmt.where(scope)
    return dict(db.execute(stmt).all())


def _lead_output(
    db: Session,
    item: CustomerLead,
    *,
    user: CurrentUser | None = None,
    order_numbers: dict[int, str] | None = None,
    customer_display_name: str | None = None,
    operation_operators: list[BusinessOperationOperator] | None = None,
    followup_names: dict[int, str] | None = None,
    creator_names: dict[str, str] | None = None,
) -> LeadOut:
    if order_numbers is None:
        order_numbers = _visible_order_numbers(db, [item], user)
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    if customer_display_name is None:
        customer = db.get(Customer, item.customer_id) if item.customer_id is not None else None
        customer_display_name = customer.display_name if customer else ""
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
        "converted_order_no": order_numbers.get(item.converted_order_id),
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
    order_numbers = _visible_order_numbers(db, items, user)
    creator_names = actor_display_names(db, [item.created_by for item in items if item.created_by])
    employee_ids = {item.followup_user_id for item in items if item.followup_user_id}
    followup_names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(employee_ids))).all()) if employee_ids else {}
    customer_ids = {item.customer_id for item in items}
    customer_names = dict(
        db.execute(
            select(Customer.id, Customer.display_name).where(Customer.id.in_(customer_ids))
        ).all()
    ) if customer_ids else {}
    operators = list_operation_operators_bulk(
        db,
        entity_type="lead",
        entity_ids=[item.lead_no for item in items],
    )
    return [
        _lead_output(
            db,
            item,
            order_numbers=order_numbers,
            customer_display_name=customer_names.get(item.customer_id, ""),
            operation_operators=operators.get(item.lead_no, []),
            creator_names=creator_names,
            followup_names=followup_names,
        )
        for item in items
    ]
