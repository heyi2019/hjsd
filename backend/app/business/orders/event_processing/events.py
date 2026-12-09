"""orders 事件登记服务（ORD-02）。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.input_validation import non_negative_amount, positive_amount
from app.shared.audit import record_audit
from app.shared.business_numbering import event_no as next_event_no
from app.core.errors import Validation
from app.shared.numbering import allocate_flow_no
from app.core.security import CurrentUser
from app.core.schemas import MAX_DATABASE_ID
from app.core.time import now_second
from app.core.state_machine import ORDER_TRANSITIONS, transition
from app.domain.enums import (
    AuditAction,
    CashflowSourceType,
    Direction,
    EventType,
    SALE_RETURN_ORDER_TYPES,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.business.shared.order_detail.timestamps import business_timestamp
from app.business.installments.creation.create_details.link import link_recovered_sale
from ..actions.delivery import post_delivery
from .events_form import _build_event_form_context, _build_event_form_extra
from .events_funding import _resolve_event_funding_context
from .events_validation import _assert_consignment_listing, _assert_event_context, _normalize_event_input
from .events_rules import (
    _apply_account_effect,
    _assert_event_allowed,
    _assert_sellable_order,
)

# 事件 → (现金流方向, 分类)。CANCEL 无固定方向：冲销方向由被冲销事件类型动态决定
# （cancellation_direction_for_offset_type：冲 BUY→IN、冲 SELL→OUT），此处以 None 占位，
# 落库前由 cancel_direction 覆盖。
EVENT_FLOW_MAP: dict[str, tuple[str | None, str]] = {
    EventType.BUY.value: (Direction.OUT.value, "BUY"),
    EventType.SELL.value: (Direction.IN.value, "SELL"),
    EventType.CANCEL.value: (None, "CANCEL"),
}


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
    historical_sale_at: datetime | None = None,
    allow_cancelled_system_unlist: bool = False,
    allow_zero_sale_cancel: bool = False,
) -> tuple[OrderEvent, Cashflow | None]:
    """登记：状态校验 → 池路由 → 事件落库 → 现金流派生 → 账号/订单状态，同一事务。

    ``source_type``/``source_id`` 是可选的显式业务来源配对（如返点事件回指
    RebateRecord）；不传时事件无来源，行为与改造前一致。
    """
    from app.shared.order_access import get_order

    if pool_id is not None and (isinstance(pool_id, bool) or not isinstance(pool_id, int) or not 0 < pool_id <= MAX_DATABASE_ID):
        raise Validation("pool_id 必须为正整数", details={"field": "pool_id"})
    if historical_cashflows_supplied and (not historical_import or event_type not in {"BUY", "SELL", "CANCEL"}):
        raise Validation("仅历史导入的资金事件可以使用独立流水明细")
    if historical_sale_at is not None and (
        not historical_import or event_type != "SELL" or historical_sale_at.tzinfo is not None
        or historical_sale_at.date() != occurred_on
    ):
        raise Validation("历史售卖时间无效")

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
    )

    order = get_order(session, order_id, user)
    order = session.execute(
        select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one()
    if allow_cancelled_system_unlist and not (
        order.order_type == "DG" and order.status == "CANCELLED"
        and event_type == "OPERATE" and operation_type == "UNLIST"
        and (form_extra or {}).get("platform_unlist_scope") == "SYSTEM"
    ):
        raise Validation("仅已取消代挂订单的本系统下架可使用此入口")
    _assert_consignment_listing(session, order, event_type=event_type, operation_type=operation_type, form_extra=form_extra)
    can_reopen_for_buy = _assert_event_context(
        session,
        order,
        event_type=event_type,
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

    if event_type == EventType.DELIVER.value:
        return post_delivery(
            session,
            order,
            occurred_on=occurred_on,
            actor=actor,
            delivery_direction=delivery_direction,
            note=note,
            bound_phone=bound_phone,
            bound_phone_owner=bound_phone_owner,
            form_extra=form_extra,
            allow_installment_delivery=allow_installment_delivery,
        )

    if event_type == EventType.SELL.value:
        _assert_sellable_order(session, order, allow_unbound_import=historical_import and order.account_id is None)

    has_cashflow = event_type in EVENT_FLOW_MAP and not installment_sale
    if not has_cashflow and event_type != EventType.DELIVER.value:
        if pool_id is not None:
            raise Validation(
                f"{event_type} 业务动作不直接选择资金账户",
                details={"field": "pool_id", "event_type": event_type},
            )
    direction, category = EVENT_FLOW_MAP.get(event_type, (None, None))
    # 买入可为零；明确完成售出取消时也可零退款，此时仅登记事件，不产生资金流水。
    zero_sale_cancel = allow_zero_sale_cancel and event_type == EventType.CANCEL.value and offset is not None and offset.event_type == EventType.SELL.value
    if not has_cashflow or event_type == EventType.BUY.value or zero_sale_cancel:
        money = non_negative_amount(amount, field="amount")
    else:
        money = positive_amount(amount, field="amount")
    if zero_sale_cancel and money == 0:
        has_cashflow = False
    (
        cancel_fully_consumed,
        accounting_attribute,
        resolved_pool_id,
        cancel_direction,
    ) = _resolve_event_funding_context(
        session,
        order,
        event_type=event_type,
        offset=offset,
        pool_id=pool_id,
        money=money,
        has_cashflow=has_cashflow,
        portion=portion,
        user=user,
    )

    historical_sale_refund = False
    if event_type == EventType.CANCEL.value and offset is not None and offset.event_type == EventType.SELL.value:
        latest_sell_id = session.scalar(
            select(OrderEvent.id).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.SELL.value,
                OrderEvent.is_posted.is_(True),
            ).order_by(OrderEvent.id.desc()).limit(1)
        )
        historical_sale_refund = latest_sell_id != offset.id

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
    if historical_sale_at is not None:
        event_form_extra["historical_sale_at"] = historical_sale_at.isoformat()

    event = OrderEvent(
        event_no=next_event_no(
            session, order_no=order.order_no, order_id=order.id, event_type=event_type
        ),
        order_id=order.id,
        event_type=event_type,
        amount=money,
        portion=portion,
        occurred_on=occurred_on,
        pool_id=resolved_pool_id,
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

    if event_type == EventType.SELL.value:
        from app.business.profit_allocation.rules import assign_sale_rule
        assign_sale_rule(session, order, occurred_on)

    if event_type == EventType.CANCEL.value:
        direction = cancel_direction

    flow: Cashflow | None = None
    if has_cashflow and not historical_cashflows_supplied:
        flow = Cashflow(
            flow_no=allocate_flow_no(session, direction),
            pool_id=event.pool_id,
            occurred_on=occurred_on,
            accounting_attribute=accounting_attribute,
            category=category,
            direction=direction,
            amount=money,
            source_type=CashflowSourceType.ORDER_EVENT.value,
            source_id=event.event_no,
            order_id=order.id,
            operator_user_ids=operator_user_ids,
            note=note,
            created_by=actor,
            updated_by=actor,
        )
        session.add(flow)

    if not historical_sale_refund and event_type in {
        EventType.BUY.value,
        EventType.SELL.value,
        EventType.CANCEL.value,
    }:
        _apply_account_effect(
            session,
            order,
            event_type,
            money,
            reopened_at=business_timestamp(occurred_on, event.posted_at) if can_reopen_for_buy else None,
            offset_event=offset,
            cancel_fully_consumed=(offset is None or cancel_fully_consumed),
            actor=actor,
        )
    if event_type == EventType.SELL.value and not installment_sale:
        # 非分期订单以 SELL 作为终态事件；分期订单不会进入此分支，
        # 它们必须通过分期合同收款并在结清后 DELIVER 完成闭环。
        order.status = transition(
            ORDER_TRANSITIONS, order.status, "COMPLETE", entity="订单"
        )
        link_recovered_sale(
            session,
            order,
            occurred_on=occurred_on,
            actor=actor,
            note=note,
        )
    elif event_type == EventType.BUY.value and can_reopen_for_buy:
        # 同一库存账号允许再次买入，重新开启该订单的业务周期。
        order.status = transition(
            ORDER_TRANSITIONS, order.status, "BUY", entity="订单"
        )
    if event_type == EventType.CANCEL.value and not historical_sale_refund and (
        (offset is None or cancel_fully_consumed)
    ):
        # 冲销事件闭环：订单进入 CANCELLED，此后不再接受任何新事件
        action = "CANCEL_SELL" if offset is not None and offset.event_type == "SELL" and (order.account_id is not None or historical_import) and order.order_type in SALE_RETURN_ORDER_TYPES else "CANCEL"
        order.status = transition(ORDER_TRANSITIONS, order.status, action, entity="订单")
    session.flush()

    # 每次售出完成后提醒本次 SELL 执行人检查分润。
    if event_type == EventType.SELL.value and not installment_sale and not historical_import:
        from app.workbench.notifications.triggers import notify_seller_to_allocate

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
            "amount": str(money),
            "pool_id": event.pool_id,
            "flow_no": flow.flow_no if flow is not None else None,
            **({"historical_sale_at": historical_sale_at.isoformat()} if historical_sale_at else {}),
        },
        reason=reason,
    )
    return event, flow


__all__ = [
    "post_event",
]
