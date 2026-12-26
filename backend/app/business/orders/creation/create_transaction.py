"""在同一事务中解析参与方、创建订单并登记初始资金。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.actor import actor_name
from app.core.errors import PermissionDenied, Validation
from app.core.security import CurrentUser, PERM_FINANCE_ORDER_EVENT_POST, PERM_ORDER_EVENT_POST
from app.settings.attachments.service import create_attachment
from app.domain.enums import IN_STOCK_ORDER_TYPES
from app.domain.trade_models.order import Order
from app.domain.trade_models.form_config import OrderFormField
from .create_parties import apply_party_context, resolve_order_parties
from app.business.orders.creation.create import create_order
from app.business.orders.creation.create_schema import OrderCreate
from app.business.orders.creation.create_inputs import order_create_form_context
from app.business.orders.creation.initial_costs import post_initial_costs
from app.business.orders.event_processing.events import post_event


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
    parties = resolve_order_parties(db, payload, user)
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
    apply_party_context(db, payload, normalized_order_type, parties, form_context)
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
        customer_roles=parties.customers,
        counterparty_roles=parties.counterparties,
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
