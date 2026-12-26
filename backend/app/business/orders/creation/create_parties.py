"""建单参与方解析、已选档案回填与来源必填规则。"""
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.business.orders.creation.create_schema import OrderCreate
from app.business.orders.participants import require_party_read, resolve_counterparty, resolve_customer_role
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.domain.parties import Counterparty, Customer
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_value import field_is_required, has_field_value


@dataclass(frozen=True)
class OrderParties:
    customers: list[tuple[int, str]]
    counterparties: list[tuple[int, str]]
    customer_role: tuple[int, str] | None
    counterparty_id: int | None


def resolve_order_parties(db: Session, payload: OrderCreate, user: CurrentUser) -> OrderParties:
    require_party_read(user, customer=bool(payload.customer_roles), counterparty=bool(payload.counterparty_roles))
    customer_roles = [(role.customer_id, role.role) for role in payload.customer_roles]
    counterparty_roles = [
        (role.counterparty_id, role.role) for role in payload.counterparty_roles
    ]
    customer_role = resolve_customer_role(db, payload.customer_input, user, update_existing=True)
    if customer_role is not None:
        customer_roles.append(customer_role)
    counterparty_id = None
    if payload.counterparty_input is not None:
        counterparty_id = resolve_counterparty(db, payload.counterparty_input, user, update_contacts=True)
        counterparty_roles.append((counterparty_id, payload.counterparty_input.role))
    return OrderParties(customer_roles, counterparty_roles, customer_role, counterparty_id)


def apply_party_context(
    db: Session, payload: OrderCreate, normalized_order_type: str, parties: OrderParties, form_context: dict,
) -> None:
    customer_roles, counterparty_roles = parties.customers, parties.counterparties
    customer_role, counterparty_id = parties.customer_role, parties.counterparty_id
    if normalized_order_type == "TH":
        supplier_id = next((party_id for party_id, role in counterparty_roles if role == "PEER"), None)
        supplier_field = db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "TH", OrderFormField.field_key == "supplier_nickname"))
        context = {**(payload.form_extra or {}), **form_context, "counterparty_id": supplier_id}
        if supplier_field and supplier_field.is_active and field_is_required(supplier_field, context) and supplier_id is None:
            raise Validation(f"字段 {supplier_field.label} 必填", details={"field_key": "supplier_nickname"})
    customer_role_key = {"HS": "SELLER", "DG": "CONSIGNOR"}.get(normalized_order_type)
    if customer_role_key:
        selected_customer_id = next((customer_id for customer_id, role in customer_roles if role == customer_role_key), None)
        form_context["customer_id"] = selected_customer_id
        customer_field = db.scalar(select(OrderFormField).where(OrderFormField.order_type_code == normalized_order_type, OrderFormField.field_key == "customer_id"))
        context = {**(payload.form_extra or {}), **form_context}
        if customer_field and customer_field.is_active and field_is_required(customer_field, context) and selected_customer_id is None:
            raise Validation(f"字段 {customer_field.label} 必填", details={"field_key": "customer_id"})
    if (customer_role is not None and payload.customer_input is not None
            and payload.customer_input.resolution is not None
            and payload.customer_input.resolution.action == "USE"):
        selected_customer = db.get(Customer, customer_role[0])
        if selected_customer is not None:
            prefix = "dg_customer_" if normalized_order_type == "DG" else "customer_"
            for field in ("source", "phone", "wechat", "qq"):
                form_context[prefix + field] = getattr(selected_customer, field)
            form_context[prefix + ("contact" if normalized_order_type == "DG" else "contact_name")] = selected_customer.contact_name
    if (counterparty_id is not None and payload.counterparty_input is not None
            and payload.counterparty_input.resolution is not None
            and payload.counterparty_input.resolution.action == "USE"):
        selected_party = db.get(Counterparty, counterparty_id)
        if selected_party is not None:
            for field in ("source", "phone", "wechat", "qq", "contact_name"):
                form_context["supplier_" + field] = getattr(selected_party, field)
    source_key = {"HS": "customer_source", "DG": "dg_customer_source", "TH": "supplier_source"}.get(normalized_order_type)
    party_id = (next((item_id for item_id, role in counterparty_roles if role == "PEER"), None)
                if normalized_order_type == "TH" else
                next((item_id for item_id, role in customer_roles if role == customer_role_key), None))
    if source_key and party_id is not None:
        party = db.get(Counterparty if normalized_order_type == "TH" else Customer, party_id)
        if party is not None:
            form_context[source_key] = party.source
        # 直接关联或明确选用已有同行时保留档案原值，其他字段仍可依赖真实来源。
        draft = payload.counterparty_input
        existing_supplier = normalized_order_type == "TH" and (
            any(role.role == "PEER" and role.counterparty_id == party_id for role in payload.counterparty_roles)
            or (party_id == counterparty_id and draft is not None
                and draft.resolution is not None and draft.resolution.action == "USE")
        )
        if existing_supplier:
            form_context["_existing_supplier"] = True
        source_field = db.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == normalized_order_type, OrderFormField.field_key == source_key))
        context = {**(payload.account_snapshot.model_dump(exclude_none=True) if payload.account_snapshot else {}),
                   **(payload.form_extra or {}), **form_context}
        if (not existing_supplier and source_field and source_field.is_active
                and field_is_required(source_field, context) and not has_field_value(form_context.get(source_key))):
            raise Validation(f"字段 {source_field.label} 必填", details={"field_key": source_key})
