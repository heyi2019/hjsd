"""在同一事务中解析参与方、创建订单并登记初始资金。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.core.actor import actor_name
from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_FINANCE_ORDER_EVENT_POST, PERM_ORDER_EVENT_POST
from app.settings.attachments.service import create_attachment
from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_value import field_is_required, has_field_value
from app.domain.parties import Counterparty, Customer
from app.business.orders.creation.create import create_order
from app.business.orders.creation.create_schema import OrderCreate
from app.business.orders.creation.create_inputs import order_create_form_context
from app.business.orders.creation.initial_costs import post_initial_costs
from app.business.orders.event_processing.events import post_event
from app.business.orders.participants import resolve_counterparty, resolve_customer_role


def create_order_transaction(db: Session, payload: OrderCreate, *, user: CurrentUser) -> Order:
    normalized_order_type = payload.order_type.strip().upper()
    if payload.initial_buy is not None and normalized_order_type not in IN_STOCK_ORDER_TYPES:
        raise Validation("只有 HS 或 TH 订单可以在创建时提交初始买入")
    if payload.initial_costs and (normalized_order_type not in IN_STOCK_ORDER_TYPES or payload.initial_buy is None):
        raise Validation("初始费用仅适用于同时提交初始买入的回收或提号订单")
    if normalized_order_type in IN_STOCK_ORDER_TYPES and payload.initial_buy is not None:
        if not (user.has(PERM_ORDER_EVENT_POST) or user.has(PERM_FINANCE_ORDER_EVENT_POST)):
            raise PermissionDenied("无权登记买入事件")
        if payload.initial_costs and not user.has(PERM_ORDER_EVENT_POST):
            raise PermissionDenied("无权登记费用事件")
    owner_id = (
        payload.owner_id
        if user.is_admin or user.owner_scope == "ALL"
        else user.id
    )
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
    for cost in payload.initial_costs:
        validate_payment_proof(db, normalized_order_type, cost.proof_images, key="expense_proof_images")
    payment_proofs = payload.proof_images or []
    if payment_proofs and payload.initial_buy is None:
        raise Validation("支付凭证必须关联初始买号支出")
    if normalized_order_type in IN_STOCK_ORDER_TYPES:
        payment_field = db.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == normalized_order_type, OrderFormField.field_key == "proof_images",
            OrderFormField.is_custom.is_(False), OrderFormField.is_active.is_(True),
        ))
        if payment_proofs and not payment_field:
            raise Validation("当前表单未启用支付凭证")
        if payment_field and payment_field.required and not payment_proofs:
            raise Validation(f"请上传{payment_field.label}", details={"field_key": "proof_images"})
    payment_pool_id = None
    if payload.initial_buy is not None:
        payment_pool_id = payload.initial_buy.pool_id
    form_context = order_create_form_context(payload, normalized_order_type, payment_pool_id)
    proofs = payload.business_proof_images or []
    form_context["business_proof_images"] = len(proofs) or None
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
    order = create_order(
        db,
        order_type=normalized_order_type,
        trade_date=payload.trade_date,
        account_snapshot=(
            payload.account_snapshot.model_dump(exclude_none=True)
            if payload.account_snapshot is not None
            else None
        ),
        actor=actor_name(user),
        account_id=payload.account_id,
        confirm_repurchase=payload.confirm_repurchase,
        owner_id=owner_id,
        note=payload.note,
        customer_roles=customer_roles,
        counterparty_roles=counterparty_roles,
        form_extra=payload.form_extra,
        form_context=form_context,
        user=user,
    )
    if payload.initial_buy is not None:
        _, buy_flow = post_event(
            db,
            order.id,
            event_type="BUY",
            amount=payload.initial_buy.amount,
            occurred_on=payload.initial_buy.occurred_on,
            actor=actor_name(user),
            pool_id=payment_pool_id,
            portion=payload.initial_buy.portion,
            note=payload.initial_buy.note,
            user=user,
        )
        if payment_proofs:
            if buy_flow is None:
                raise Validation("支付凭证必须关联初始买号支出")
            for index, proof in enumerate(payment_proofs, 1):
                create_attachment(
                    db, entity_type="cashflow", entity_id=buy_flow.flow_no, user=user,
                    file_name=f"支付凭证-{index}", content_type="application/octet-stream", content_base64=proof,
                    creation_proof=True, allow_duplicate=True,
                )
    post_initial_costs(db, order, payload.initial_costs, actor=actor_name(user), user=user)
    for index, proof in enumerate(proofs, 1):
        create_attachment(
            db, entity_type="order", entity_id=order.order_no, user=user,
            file_name=f"业务凭证-{index}", content_type="application/octet-stream", content_base64=proof,
            creation_proof=True, allow_duplicate=True,
        )
    return order
