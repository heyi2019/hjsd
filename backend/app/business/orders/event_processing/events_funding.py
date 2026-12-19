"""订单事件金额、资金账户及派生流水。"""
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.business.shared.cancellation.refund_basis import commission_receipts
from app.business.shared.cancellation.cancellation_model import (
    assert_original_funding_consistent, cancellation_direction_for_offset_type,
)
from app.core.errors import ErrorCode, NotFound, Validation
from app.core.input_validation import non_negative_amount, positive_amount
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.cashflow_attributes import accounting_attribute_for_order_event
from app.domain.enums import CashflowSourceType, Direction, EventType, Portion
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.field_definitions.order_types import get_order_type_by_code
from app.settings.field_definitions.pools import assert_pool_usable, require_pool_id
from app.shared.numbering import allocate_flow_no


@dataclass(frozen=True)
class EventFunding:
    amount: Decimal
    pool_id: int | None = None
    direction: str | None = None
    accounting_attribute: str | None = None
    cancel_fully_consumed: bool = False


def _validate_refund(
    session: Session, offset: OrderEvent, pool_id: int | None, money: Decimal, limit: Decimal,
) -> bool:
    """核对退款账户与剩余可退金额，返回是否已全额退回。"""
    if money > 0:
        assert_original_funding_consistent(session, offset)
    if pool_id is not None and pool_id != offset.pool_id:
        raise Validation(
            "退款必须使用原交易的资金账户",
            details={
                "offset_event_id": offset.id,
                "offset_pool_id": offset.pool_id,
                "pool_id": pool_id,
            },
        )
    already_cancelled = session.scalar(
        select(func.coalesce(func.sum(OrderEvent.amount), 0)).where(
            OrderEvent.offset_event_id == offset.id,
            OrderEvent.event_type == EventType.CANCEL.value,
            OrderEvent.is_posted.is_(True),
        )
    ) or 0
    remaining = limit - to_money(already_cancelled)
    if money > remaining:
        raise Validation(
            f"退款金额超过原交易剩余可退金额 {remaining}",
            details={
                "offset_event_id": offset.id,
                "remaining": str(remaining),
                "amount": str(money),
            },
        )
    return money == remaining


def resolve_event_funding(
    session: Session,
    order: Order,
    *,
    event_type: str,
    offset: OrderEvent | None,
    pool_id: int | None,
    amount: Any,
    installment_sale: bool,
    allow_zero_sale_cancel: bool,
    imported_commission: Decimal | None = None,
    allow_missing_sale_amount: bool = False,
    portion: str,
    user: CurrentUser | None,
) -> EventFunding:
    if installment_sale or event_type not in {EventType.BUY.value, EventType.SELL.value, EventType.CANCEL.value}:
        if pool_id is not None:
            raise Validation(
                f"{event_type} 业务动作不直接选择资金账户",
                details={"field": "pool_id", "event_type": event_type},
            )
        return EventFunding(amount=non_negative_amount(amount, field="amount"))

    # 只有明确完成售出取消时可零退款。仍需验证原交易，不派生资金流水。
    zero_sale_cancel = allow_zero_sale_cancel and offset is not None and offset.event_type == EventType.SELL.value
    if allow_missing_sale_amount and order.order_type == "DG" and event_type == EventType.SELL.value and amount is None:
        money = Decimal("0.00")
    elif event_type == EventType.BUY.value or zero_sale_cancel:
        money = non_negative_amount(amount, field="amount")
    else:
        money = positive_amount(amount, field="amount")

    fully_refunded = False
    if offset is not None:
        limit = to_money(offset.amount)
        if order.order_type == "DG" and offset.event_type == "SELL":
            limit = (commission_receipts(session, [offset])[offset.id]
                     if imported_commission is None else imported_commission)
        fully_refunded = _validate_refund(session, offset, pool_id, money, limit)
        if money == 0:
            return EventFunding(amount=money, cancel_fully_consumed=fully_refunded)
        direction = cancellation_direction_for_offset_type(offset.event_type)
        pool_id = offset.pool_id
    else:
        direction = Direction.OUT.value if event_type == EventType.BUY.value else Direction.IN.value

    if event_type == EventType.BUY.value and portion == Portion.PRINCIPAL.value:
        definition = get_order_type_by_code(session, order.order_type)
        if definition is not None and definition.is_zero_principal:
            raise Validation(
                f"业务 {order.order_type}（{definition.name}）为零本金型，不能登记本金支出",
                code=ErrorCode.ZERO_PRINCIPAL_FORBIDDEN,
                details={"order_type": order.order_type, "portion": portion},
            )
    accounting_attribute = accounting_attribute_for_order_event(order.order_type, event_type)
    resolved_pool_id = require_pool_id(pool_id)
    if user is not None and not user.can_see_pool(resolved_pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": resolved_pool_id})
    assert_pool_usable(session, resolved_pool_id)
    return EventFunding(
        amount=money, pool_id=resolved_pool_id, direction=direction,
        accounting_attribute=accounting_attribute, cancel_fully_consumed=fully_refunded,
    )


def post_event_cashflow(session: Session, event: OrderEvent, funding: EventFunding) -> Cashflow | None:
    """从已登记的事件派生流水，保留来源编号与操作人。"""
    if funding.direction is None:
        return None
    flow = Cashflow(
        flow_no=allocate_flow_no(session, funding.direction),
        pool_id=event.pool_id,
        occurred_on=event.occurred_on,
        accounting_attribute=funding.accounting_attribute,
        category=event.event_type,
        direction=funding.direction,
        amount=event.amount,
        source_type=CashflowSourceType.ORDER_EVENT.value,
        source_id=event.event_no,
        order_id=event.order_id,
        operator_user_ids=event.operator_user_ids,
        note=event.note,
        created_by=event.created_by,
        updated_by=event.updated_by,
    )
    session.add(flow)
    return flow
