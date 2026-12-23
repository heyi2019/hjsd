"""订单事件登记及取消售出的事务编排。"""
from app.shared.forms.payment_proof import validate_payment_proof
from app.settings.attachments.service import attach_order_payment
from app.business.shared.recovered_sale import reconcile_resale
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import SALE_RETURN_ORDER_TYPES
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.orders.order_access import assert_orders_visible
from app.business.orders.event_processing.event_schema import EventCreate
from app.business.orders.event_processing.events import post_event as orders_post_event
from app.business.orders.event_processing.consignment import post_consignment_operation


def register_order_event(db: Session, order: Order, payload: EventCreate, user: CurrentUser) -> tuple[OrderEvent, Cashflow | None]:
    """登记事件及状态变更，由调用方事务统一提交或回滚。"""
    order_id = order.id
    event_type = payload.event_type.strip().upper()
    if payload.proof_images and (event_type != "CANCEL" or not payload.amount):
        raise Validation("凭证仅支持有实际退款的取消操作")
    if "sale_cancel_finalized" in (payload.form_extra or {}):
        raise Validation("售出取消状态由系统确定")
    if event_type == "SELL" and (payload.sale_mode or "").strip().upper() == "INSTALLMENT":
        raise Validation("分期请通过分期售出入口办理，确保售出及合约同步登记")
    if event_type == "REBATE":
        raise Validation("返点请通过返点登记，确保同时生成收入流水")
    if payload.finalize_sale_cancel:
        order = db.execute(select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)).scalar_one()
        assert_orders_visible(db, [order], user)
        offset = db.get(OrderEvent, payload.offset_event_id, populate_existing=True) if payload.offset_event_id else None
        account = db.scalar(select(Account).where(Account.id == order.account_id).with_for_update().execution_options(populate_existing=True)) if order.account_id else None
        latest_sell_id = db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
        ).order_by(OrderEvent.id.desc()).limit(1))
        if order.order_type not in SALE_RETURN_ORDER_TYPES or event_type != "CANCEL" or offset is None or offset.order_id != order.id or offset.event_type != "SELL" or not offset.is_posted or offset.id != latest_sell_id or account is None or account.status != "SOLD" or order.status != "COMPLETED":
            raise Validation("取消售出必须选择该订单已售出的流水")
    operation_type = (payload.operation_type or "").strip().upper()
    if event_type == "OPERATE" and operation_type == "UNLIST" and str((payload.form_extra or {}).get("platform_unlist_scope") or "").strip().upper() == "SYSTEM":
        raise Validation("本系统下架请通过下架操作执行")
    if event_type == "OPERATE" and operation_type in {"CONSIGNMENT", "UNLIST"}:
        event, flow = post_consignment_operation(
            db,
            order_id,
            operation_type=operation_type,
            occurred_on=payload.occurred_on,
            actor=_actor(user),
            note=payload.note,
            reason=payload.reason,
            operator_user_ids=payload.operator_user_ids,
            form_extra=payload.form_extra,
            form_extra_scope="CONSIGN" if operation_type == "CONSIGNMENT" else "INVOID",
            user=user,
        )
    else:
        form_scope = None
        if event_type == "CANCEL":
            offset = db.get(OrderEvent, payload.offset_event_id, populate_existing=True) if payload.offset_event_id else None
            form_scope = "INVREFUND" if offset is not None and offset.event_type == "BUY" else "ORDERCANC"
            if payload.amount:
                validate_payment_proof(db, form_scope, payload.proof_images)
        event, flow = orders_post_event(
            db,
            order_id,
            event_type=event_type,
            sale_mode=payload.sale_mode,
            operation_type=payload.operation_type,
            amount=payload.amount,
            occurred_on=payload.occurred_on,
            actor=_actor(user),
            pool_id=payload.pool_id,
            portion=payload.portion,
            delivery_direction=payload.delivery_direction,
            offset_event_id=payload.offset_event_id,
            reason=payload.reason,
            operator_user_ids=payload.operator_user_ids,
            note=payload.note,
            bound_phone=payload.bound_phone,
            bound_phone_owner=payload.bound_phone_owner,
            form_extra_scope=form_scope,
            form_extra=payload.form_extra,
            allow_zero_sale_cancel=payload.finalize_sale_cancel,
            user=user,
        )
    attach_order_payment(db, flow, payload.proof_images, user)
    if payload.finalize_sale_cancel:
        event.form_extra = {**(event.form_extra or {}), "sale_cancel_finalized": True}
    if payload.finalize_sale_cancel and order.status == "COMPLETED":
        before = {"order_status": order.status, "account_status": account.status}
        order.status = transition(ORDER_TRANSITIONS, order.status, "CANCEL_SELL", entity="订单")
        account.status = transition(ACCOUNT_TRANSITIONS, account.status, "CANCEL_SELL", entity="账号")
        order.updated_by = account.updated_by = _actor(user)
        reconcile_resale(db, order, _actor(user))
        record_audit(db, action="ORDER_CANCEL", entity_type="sale_cancel", entity_id=order.order_no,
            actor=_actor(user), before=before, after={"order_status": order.status, "account_status": account.status}, reason=payload.reason)
    return event, flow
