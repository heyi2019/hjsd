"""orders 事件登记服务（ORD-02）。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal

from typing import Any

from sqlalchemy import select
from app.business.orders.inventory_dates import validate_inventory_dates
from app.shared.orders.order_access import assert_orders_visible
from sqlalchemy.orm import Session

from app.business.profit_allocation.notifications import notify_seller_to_allocate
from app.business.profit_allocation.rules import assign_sale_rule
from app.business.shared.listing_state import check_unlisting_time, require_unlisted_inventory, validate_listing_stamp
from app.business.shared.installment_sale_dates import validate_full_resale
from app.core.errors import PermissionDenied, Validation
from app.core.security import (
    CurrentUser, PERM_INVENTORY_CANCEL, PERM_ORDER_CANCEL, PERM_ORDER_EVENT_POST, PERM_ORDER_SALE,
)
from app.core.time import now_second
from app.domain.enums import AuditAction, EventType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.business_numbering import event_no as next_event_no
from app.shared.orders.order_access import get_order
from app.shared.orders.installment_customers import customer_snapshot

from .delivery import post_delivery
from .events_form import _build_event_form_context, _build_event_form_extra
from .events_funding import post_event_cashflow, resolve_event_funding
from .events_rules import _assert_event_allowed
from .events_state import apply_event_state
from .events_validation import _assert_event_context, _normalize_event_input


def require_order_action(user: CurrentUser, event_type: str) -> None:
    """售出和取消需独立授权，覆盖直接登记、库存售出、台账追加及导入。"""
    if event_type == EventType.SELL.value and not user.has(PERM_ORDER_SALE):
        raise PermissionDenied("当前角色无权售出订单")
    if event_type == EventType.CANCEL.value and not user.has(PERM_ORDER_CANCEL):
        raise PermissionDenied("当前角色无权取消订单及退款")


def post_event(
    session: Session,
    order_id: int,
    *,
    event_type: str,
    sale_mode: str | None = None,
    operation_type: str | None = None,
    rebate_type: str | None = None,
    amount: Any = 0,
    occurred_on: date,
    actor: str,
    pool_id: int | None = None,
    portion: str = "PRINCIPAL",
    delivery_direction: str | None = None,
    offset_event_id: int | None = None,
    reason: str | None = None,
    operator_user_ids: list[int] | None = None,
    note: str | None = None,
    bound_phone: str | None = None,
    bound_phone_owner: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    form_extra_scope: str | None = None,
    form_extra_context: Mapping[str, Any] | None = None,
    source_type: str | None = None,
    source_id: str | None = None,
    user: CurrentUser | None = None,
    allow_installment_delivery: bool = False,
    historical_import: bool = False,
    historical_cashflows_supplied: bool = False,
    imported_commission: Decimal | None = None,
    historical_sale_at: datetime | None = None,
    allow_cancelled_system_unlist: bool = False,
    finalize_sale_cancel: bool = False,
    inventory_refund: bool = False,
) -> tuple[OrderEvent, Cashflow | None]:
    """登记：状态校验 → 池路由 → 事件落库 → 现金流派生 → 账号/订单状态，同一事务。

    ``source_type``/``source_id`` 是可选的显式业务来源配对（如返点事件回指
    RebateRecord）；不传时事件无来源，行为与改造前一致。
    """
    # 仅取消入库服务内部指定此路径；普通退款和导入仍按订单取消授权。
    if inventory_refund:
        if event_type != EventType.CANCEL.value or user is None or not (
            user.has(PERM_INVENTORY_CANCEL) and user.has(PERM_ORDER_EVENT_POST)
        ):
            raise PermissionDenied("当前角色无权办理库存退款")
    elif user is not None:
        require_order_action(user, event_type)
    (
        sale_mode,
        operation_type,
        rebate_type,
        installment_sale,
        portion,
        allow_installment_delivery,
    ) = _normalize_event_input(
        event_type=event_type,
        sale_mode=sale_mode,
        operation_type=operation_type,
        rebate_type=rebate_type,
        portion=portion,
        allow_installment_delivery=allow_installment_delivery,
        pool_id=pool_id,
        occurred_on=occurred_on,
        historical_import=historical_import,
        historical_cashflows_supplied=historical_cashflows_supplied,
        historical_sale_at=historical_sale_at,
    )

    order = get_order(session, order_id, user)
    order = session.execute(
        select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one()
    assert_orders_visible(session, [order], user)
    can_reopen_for_buy = _assert_event_context(
        session,
        order,
        event_type=event_type,
        operation_type=operation_type,
        form_extra=form_extra,
        operator_user_ids=operator_user_ids,
        pool_id=pool_id,
        user=user,
        allow_cancelled_system_unlist=allow_cancelled_system_unlist,
    )

    offset = _assert_event_allowed(
        session,
        order,
        event_type,
        offset_event_id=offset_event_id,
        reason=reason,
        allow_unbound_import=historical_import and order.account_id is None,
    )

    if event_type == EventType.BUY.value:
        validate_inventory_dates(session, order, buy_on=occurred_on)
    if inventory_refund and (offset is None or offset.event_type != EventType.BUY.value):
        raise Validation("取消入库必须选择本订单的买入流水")
    if event_type == EventType.SELL.value:
        if not installment_sale:
            validate_full_resale(session, order.id, occurred_on)
        validate_inventory_dates(session, order, sale_on=occurred_on, installment_sale=installment_sale)
    if offset is not None and occurred_on < offset.occurred_on:
        raise Validation("退款日期不能早于原交易")
    if event_type == EventType.DELIVER.value:
        return post_delivery(
            session,
            order,
            occurred_on=occurred_on,
            actor=actor,
            delivery_direction=delivery_direction,
            operator_user_ids=operator_user_ids,
            note=note,
            bound_phone=bound_phone,
            bound_phone_owner=bound_phone_owner,
            form_extra=form_extra,
            allow_installment_delivery=allow_installment_delivery,
        )

    funding = resolve_event_funding(
        session, order, event_type=event_type, offset=offset, pool_id=pool_id,
        amount=amount, installment_sale=installment_sale, allow_zero_sale_cancel=finalize_sale_cancel,
        imported_commission=imported_commission if historical_import else None,
        allow_missing_sale_amount=historical_import and historical_cashflows_supplied,
        portion=portion, user=user,
    )

    if (not inventory_refund and offset is not None and offset.event_type == EventType.BUY.value
            and funding.cancel_fully_consumed):
        validate_inventory_dates(session, order, exit_on=occurred_on)
        require_unlisted_inventory(session, order.id)

    field_context = _build_event_form_context(
        order_id=order.id, event_type=event_type, operation_type=operation_type,
        amount=amount, pool_id=pool_id, operator_user_ids=operator_user_ids,
        bound_phone=bound_phone, bound_phone_owner=bound_phone_owner, note=note,
        occurred_on=occurred_on, offset_event_id=offset_event_id, reason=reason,
        form_extra=form_extra, form_extra_context=form_extra_context,
    )
    event_form_extra = _build_event_form_extra(
        session,
        order,
        event_type=event_type,
        sale_mode=sale_mode,
        operation_type=operation_type,
        rebate_type=rebate_type,
        bound_phone=bound_phone,
        bound_phone_owner=bound_phone_owner,
        form_extra=form_extra,
        form_extra_scope=form_extra_scope,
        form_extra_context=field_context,
        actor=actor,
    )
    validate_listing_stamp(operation_type, occurred_on, event_form_extra)
    if operation_type == "UNLIST" and (listing_id := event_form_extra.get("consignment_event_id")) is not None:
        listing = session.get(OrderEvent, listing_id)
        if (listing is None or listing.order_id != order.id or not listing.is_posted
                or (listing.form_extra or {}).get("operation_type") != "CONSIGNMENT"):
            raise Validation("请选择本订单的上架记录")
        check_unlisting_time(listing, occurred_on, event_form_extra)
    if finalize_sale_cancel:
        if offset is None or offset.event_type != EventType.SELL.value:
            raise Validation("售出取消必须关联售出事件")
        event_form_extra["sale_cancel_finalized"] = True
    if historical_import and historical_cashflows_supplied and order.order_type == "DG" and event_type == "SELL" and amount is None:
        event_form_extra["historical_sale_amount_missing"] = True
    if historical_sale_at is not None:
        event_form_extra["historical_sale_at"] = historical_sale_at.isoformat()

    event = OrderEvent(
        event_no=next_event_no(
            session, order_no=order.order_no, order_id=order.id, event_type=event_type
        ),
        order_id=order.id,
        event_type=event_type,
        amount=funding.amount,
        portion=portion,
        occurred_on=occurred_on,
        pool_id=funding.pool_id,
        offset_event_id=offset_event_id,
        reason=reason,
        operator_user_ids=operator_user_ids,
        note=note,
        form_extra=event_form_extra or None,
        source_type=source_type,
        source_id=source_id,
        is_posted=True,
        posted_at=now_second(),
        created_by=actor,
        updated_by=actor,
    )
    session.add(event)
    session.flush()

    if event_type == "OPERATE" and (event.form_extra or {}).get("operation_type") == "CONSIGNMENT":
        validate_inventory_dates(session, order, listing_id=event.id)

    flow = None if historical_cashflows_supplied else post_event_cashflow(session, event, funding)
    apply_event_state(
        session, order, event, offset=offset, cancel_fully_consumed=funding.cancel_fully_consumed,
        can_reopen_for_buy=can_reopen_for_buy, installment_sale=installment_sale,
        historical_import=historical_import, actor=actor,
    )
    session.flush()

    if event_type == EventType.SELL.value:
        assign_sale_rule(session, order, occurred_on)
        session.flush()

    # 每次售出完成后提醒本次 SELL 执行人检查分润。
    if event_type == EventType.SELL.value and not installment_sale and not historical_import:
        notify_seller_to_allocate(session, order, event, actor=actor)

    record_audit(
        session,
        action=AuditAction.EVENT_POST,
        entity_type="order_event",
        entity_id=event.event_no,
        actor=actor,
        after={
            "order_no": order.order_no,
            "event_type": event_type,
            "amount": str(funding.amount),
            "pool_id": event.pool_id,
            "flow_no": flow.flow_no if flow is not None else None,
            **(customer_snapshot([(field_context["sale_customer_link"], "BUYER")] if field_context.get("sale_customer_link") else [])
               if event_type == EventType.SELL.value and not installment_sale else {}),
            **({"historical_sale_at": historical_sale_at.isoformat()} if historical_sale_at else {}),
        },
        reason=reason,
    )
    return event, flow


__all__ = [
    "post_event",
]
