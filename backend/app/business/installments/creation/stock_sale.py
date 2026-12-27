"""分期售出、合约与首付款的事务编排。"""
from sqlalchemy.orm import Session

from app.settings.attachments.proofs import attach_sale_business_proofs
from app.core.actor import actor_name as _actor
from app.core.errors import Validation
from app.core.time import now_second
from app.core.security import CurrentUser
from app.domain.trade_models.installment import Installment
from app.business.installments.creation import create as inst_create
from app.business.installments.schemas.creation import StockSaleIn
from app.business.installments.repayments.pay import pay as inst_pay
from app.business.orders.event_processing.events import post_event as orders_post_event
from app.shared.orders.installment_amounts import display_period
from app.business.orders.actions.sale_details import apply_sale_details, sale_form_context


def execute_stock_sale(db: Session, payload: StockSaleIn, user: CurrentUser) -> Installment:
    """在调用方事务中写入售出、分期合约及首付款。"""
    if payload.paid_on > now_second().date():
        raise Validation("分期售出日期不能晚于今天", details={"field": "paid_on"})
    if payload.first_due_on < payload.paid_on:
        raise Validation(f"第 {display_period(1, payload.down_payment)} 期到期日不能早于售出日期", details={"field": "first_due_on"})
    for term in payload.schedule or ():
        if term.due_on < payload.paid_on:
            raise Validation(f"第 {display_period(term.period_no, payload.down_payment)} 期到期日不能早于售出日期",
                             details={"field": "schedule", "period_no": term.period_no})
    if payload.down_payment > 0 and payload.pool_id is None:
        raise Validation("请选择首付收款资金账户", details={"field": "pool_id"})
    buyer_id = apply_sale_details(db, payload.order_id, customer_input=payload.customer_input,
                                  delivery_form_extra=payload.delivery_form_extra, user=user)
    field_context = sale_form_context(db, payload.customer_input, payload.delivery_form_extra)
    field_context.update({
        "sale_customer_link": buyer_id,
        "business_proof_images": len(payload.business_proof_images or []) or None,
        "proof_images": len(payload.proof_images or []) or None,
        "pool_id": payload.pool_id, "down_payment": payload.down_payment, "service_fee": payload.service_fee,
        "periods": display_period(payload.periods, payload.down_payment), "per_period_service_fee": payload.per_period_service_fee,
        "per_period": payload.per_period, "note": payload.note,
    })
    sale, _ = orders_post_event(
        db, payload.order_id, event_type="SELL", sale_mode="INSTALLMENT",
        amount=payload.principal, occurred_on=payload.paid_on, actor=_actor(user),
        portion="PROFIT", operator_user_ids=payload.operator_user_ids, note=payload.note,
        bound_phone=(payload.delivery_form_extra or {}).get("bound_phone"),
        bound_phone_owner=(payload.delivery_form_extra or {}).get("bound_phone_owner"),
        form_extra=payload.form_extra, form_extra_context=field_context, user=user,
    )
    item = inst_create.create_installment(
        db, order_id=payload.order_id, contract_type="STOCK_SALE", principal=payload.principal,
        sold_on=sale.occurred_on, buyer_id=buyer_id,
        down_payment=payload.down_payment, service_fee=payload.service_fee, periods=payload.periods,
        per_period_service_fee=payload.per_period_service_fee, per_period=payload.per_period,
        adjust_final_period=payload.adjust_final_period, first_due_on=payload.first_due_on,
        actor=_actor(user), user=user, note=payload.note,
        schedule=payload.schedule,
        operator_user_ids=payload.operator_user_ids,
    )
    if payload.down_payment > 0:
        inst_pay(db, item.id, amount=payload.down_payment, paid_on=payload.paid_on, period_no=0,
                 pool_id=payload.pool_id, actor=_actor(user), operator_user_ids=payload.operator_user_ids,
                 validate_form_fields=False, user=user, sale_proofs=payload.proof_images)
    attach_sale_business_proofs(db, payload.order_id, payload.business_proof_images, user)
    return item
