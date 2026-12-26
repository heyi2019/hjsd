"""全款售出事务编排。"""
from sqlalchemy.orm import Session

from app.settings.attachments.service import attach_sale_business_proofs, attach_sale_proofs
from app.core.actor import actor_name as _actor
from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.business.orders.actions.stock_sale_schema import StockSaleIn
from app.business.orders.event_processing.events import post_event as orders_post_event
from app.business.orders.actions.sale_details import apply_sale_details, sale_form_context


def execute_stock_sale(db: Session, order_id: int, payload: StockSaleIn, user: CurrentUser) -> tuple[OrderEvent, Cashflow | None]:
    """在调用方事务中写入买家、交付资料与售出事件。"""
    buyer_id = apply_sale_details(db, order_id, customer_input=payload.customer_input,
                                  delivery_form_extra=payload.delivery_form_extra, user=user)
    field_context = sale_form_context(db, payload.customer_input, payload.delivery_form_extra)
    field_context.update({
        "sale_customer_link": buyer_id,
        "business_proof_images": len(payload.business_proof_images or []) or None,
        "proof_images": len(payload.proof_images or []) or None,
        "sale_amount": payload.sale_amount,
        "bound_phone": payload.bound_phone if payload.bound_phone is not None else field_context["bound_phone"],
        "bound_phone_owner": payload.bound_phone_owner if payload.bound_phone_owner is not None else field_context["bound_phone_owner"],
    })
    event, flow = orders_post_event(
        db, order_id, event_type="SELL", sale_mode="FULL", amount=payload.amount,
        occurred_on=payload.occurred_on, actor=_actor(user), pool_id=payload.pool_id,
        portion="PROFIT", operator_user_ids=payload.operator_user_ids, note=payload.note,
        bound_phone=field_context["bound_phone"], bound_phone_owner=field_context["bound_phone_owner"],
        form_extra={**(payload.form_extra or {}), **({"sale_amount": str(payload.sale_amount)} if payload.sale_amount is not None else {})},
        form_extra_context=field_context,
        user=user,
    )
    attach_sale_proofs(db, flow, payload.proof_images, user)
    attach_sale_business_proofs(db, order_id, payload.business_proof_images, user)
    return event, flow
