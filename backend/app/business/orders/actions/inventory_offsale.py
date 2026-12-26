"""库存出库：取消平台上架并处理订单、账户和退款。"""
from sqlalchemy import select
from app.shared.forms.payment_proof import validate_payment_proof
from app.settings.attachments.service import attach_order_payment
from app.shared.orders.order_access import assert_orders_visible
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.errors import Validation
from app.core.security import CurrentUser
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import AccountStatus, CONSIGNMENT_ORDER_TYPE, EventType, InventoryStatus, InventoryType, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import validate_form_extra
from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
from app.business.orders.event_processing.events import post_event as orders_post_event
from app.business.shared.cancellation.cancellation_model import cancel_order as orders_cancel_order
from app.business.shared.cancellation.consignment_return_validation import can_offsale_after_returned_sales
from app.business.shared.listing_state import active_listings_from_events


def execute_inventory_offsale(db: Session, order: Order, payload: InventoryOffsaleIn, user: CurrentUser) -> None:
    """在调用方事务中执行出库；不提交，以便与幂等记录一起回滚。"""
    order = db.execute(
        select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one()
    assert_orders_visible(db, [order], user)
    if order.account_id is None:
        raise Validation("订单未关联库存账号")
    if payload.unlisted_at.tzinfo is not None or payload.unlisted_at.date() != payload.occurred_on:
        raise Validation("下架时间须为本地时间且日期须与业务日期一致")
    if not payload.reason.strip():
        raise Validation("取消必须填写原因")
    form_scope = "INVOID" if order.order_type == CONSIGNMENT_ORDER_TYPE else "INVREFUND"
    field_context = {
        "reason": payload.reason, "amount": payload.amount, "pool_id": payload.pool_id,
        "offset_event_id": payload.offset_event_id, "operator_user_ids": payload.operator_user_ids,
        "occurred_on": payload.occurred_on, "unlisted_at": payload.unlisted_at,
        "listing_id": "SYSTEM" if order.order_type == CONSIGNMENT_ORDER_TYPE else None,
    }
    if payload.proof_images and (form_scope != "INVREFUND" or not payload.amount):
        raise Validation("无退回流水，不能上传凭证")
    checked_extra = validate_form_extra(
        db, order_type_code=form_scope, values=payload.form_extra, context=field_context,
    )
    events = list(db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all())
    cancelled_consignment = order.order_type == CONSIGNMENT_ORDER_TYPE and order.status == OrderStatus.CANCELLED.value
    if order.order_type == CONSIGNMENT_ORDER_TYPE:
        account = db.scalar(select(Account).where(Account.id == order.account_id).with_for_update())
        if (account is None or account.status != AccountStatus.WAITING.value
                or account.inventory_status != InventoryStatus.IN_STOCK.value
                or account.inventory_type != InventoryType.CONSIGNMENT.value):
            raise Validation("只有仍在库的代挂账号才能办理系统出库")
        posted_events = [event for event in events if event.is_posted]
        if any(event.event_type in {EventType.BUY.value, EventType.SELL.value, EventType.CANCEL.value}
               for event in posted_events):
            if not can_offsale_after_returned_sales(
                db, order, posted_events, allow_recorded_rebate=True, allow_cancelled_order=cancelled_consignment,
            ):
                raise Validation("代挂订单尚未确认取消售出，或售出、退款的资金记录不一致，请核对后再办理本系统下架")
    if order.order_type != "DG":
        if payload.amount is None:
            raise Validation("请填写退回金额")
        if payload.amount > 0:
            if payload.pool_id is None or payload.offset_event_id is None:
                raise Validation("有退款时必须选择资金账户和买入流水")
            offset = next((event for event in events if event.is_posted and event.id == payload.offset_event_id and event.event_type == "BUY"), None)
            if offset is None:
                raise Validation("取消入库必须选择本订单的买入流水")
        account = db.scalar(select(Account).where(Account.id == order.account_id).with_for_update())
        if account is None or account.status != "WAITING":
            raise Validation("只有在库账号才能取消入库")
        # 零退回没有退款事件，也须核对当前入库周期。重开时以最后登记的买入为准。
        purchase = max((event for event in events if event.is_posted and event.event_type == EventType.BUY.value),
                       key=lambda event: event.id, default=None)
        entry_date = purchase.occurred_on if purchase else account.buy_date or order.trade_date
        # 建单时的默认写入时间不代表历史业务日，单独登记的入库时间则必须满足。
        if account.inventory_entry_at and account.inventory_entry_at != order.created_at.replace(microsecond=0):
            entry_date = max(entry_date, account.inventory_entry_at.date())
        if payload.occurred_on < entry_date:
            raise Validation("取消入库日期不能早于本次入库日期", details={"field": "occurred_on"})
    active_listings = active_listings_from_events(events)
    extra_base = {**checked_extra, "platform_unlist_scope": "SYSTEM", "platform_unlisted_at": payload.unlisted_at.isoformat(timespec="minutes")}
    system_unlist_recorded = False
    for event in events:
        extra = event.form_extra or {}
        if not event.is_posted or event.event_type != "OPERATE" or extra.get("operation_type") != "CONSIGNMENT":
            continue
        platforms = extra.get("consignment_platforms") or []
        for platform in platforms:
            if not isinstance(platform, str):
                continue
            listing = (event.id, platform.strip())
            if listing not in active_listings:
                continue
            active_listings.remove(listing)
            orders_post_event(db, order.id, event_type="OPERATE", operation_type="UNLIST",
                occurred_on=payload.occurred_on, actor=_actor(user), operator_user_ids=payload.operator_user_ids,
                form_extra_scope=form_scope, form_extra_context=field_context,
                form_extra={**extra_base, "platform_unlist_scope": "SYSTEM" if order.order_type == CONSIGNMENT_ORDER_TYPE else "PLATFORM", "consignment_event_id": event.id, "consignment_platforms": [platform]}, user=user,
                allow_cancelled_system_unlist=cancelled_consignment)
            if order.order_type == CONSIGNMENT_ORDER_TYPE:
                system_unlist_recorded = True
    if order.order_type == CONSIGNMENT_ORDER_TYPE and not system_unlist_recorded:
        orders_post_event(db, order.id, event_type="OPERATE", operation_type="UNLIST",
            occurred_on=payload.occurred_on, actor=_actor(user), operator_user_ids=payload.operator_user_ids,
            reason=payload.reason, form_extra_scope=form_scope, form_extra_context=field_context,
            form_extra=extra_base, user=user, allow_cancelled_system_unlist=cancelled_consignment)
    if order.order_type == CONSIGNMENT_ORDER_TYPE:
        if cancelled_consignment:
            account.status = transition(ACCOUNT_TRANSITIONS, account.status, "VOID", entity="账号")
            order.form_extra = {**(order.form_extra or {}), **extra_base}
            order.updated_by = account.updated_by = _actor(user)
            record_audit(db, action="ORDER_CANCEL", entity_type="inventory_cancel", entity_id=order.order_no,
                actor=_actor(user), before={"order_status": order.status, "account_status": "WAITING"},
                after={"order_status": order.status, "account_status": account.status}, reason=payload.reason)
        else:
            orders_cancel_order(db, order.id, actor=_actor(user), reason=payload.reason,
                form_extra=extra_base, form_extra_scope="INVOID", form_extra_context=field_context, user=user,
                allow_recorded_rebate=True, allow_returned_sales=True)
    else:
        before = {"order_status": order.status, "account_status": account.status}
        if payload.amount > 0:
            validate_payment_proof(db, form_scope, payload.proof_images)
            _, flow = orders_post_event(db, order.id, event_type="CANCEL", amount=payload.amount,
                occurred_on=payload.occurred_on, actor=_actor(user), pool_id=payload.pool_id,
                portion=payload.portion, offset_event_id=payload.offset_event_id, reason=payload.reason,
                operator_user_ids=payload.operator_user_ids,
                form_extra=checked_extra, form_extra_scope=form_scope, form_extra_context=field_context,
                user=user)
            attach_order_payment(db, flow, payload.proof_images, user)
        # 全额退回时 post_event 已推进状态，仍须记录本次明确取消入库的业务事实。
        if order.status != "CANCELLED":
            order.status = transition(ORDER_TRANSITIONS, order.status, "CANCEL", entity="订单")
            account.status = transition(ACCOUNT_TRANSITIONS, account.status, "VOID", entity="账号")
        order.form_extra = {
            **(order.form_extra or {}), **checked_extra,
            "platform_unlisted_at": payload.unlisted_at.isoformat(timespec="minutes"),
        }
        order.updated_by = account.updated_by = _actor(user)
        record_audit(db, action="ORDER_CANCEL", entity_type="inventory_cancel", entity_id=order.order_no,
            actor=_actor(user), before=before, after={"order_status": order.status, "account_status": account.status}, reason=payload.reason)
