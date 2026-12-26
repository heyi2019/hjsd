"""订单交付的方向、凭证及业务状态校验。"""
from collections.abc import Sequence
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, Validation
from app.domain.enums import EventType, OrderStatus
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


def _check_delivery_date(direction: str, trade_date: date, delivery_date: date) -> None:
    if delivery_date < trade_date:
        label = "售出" if direction == "SELL" else "买入"
        raise Validation(f"交付日期不能早于本次{label}日期", code=ErrorCode.DELIVERY_CONDITION_UNMET,
                         details={"field": "occurred_on", "delivery_direction": direction})


def validate_edited_delivery_dates(events: Sequence[OrderEvent], changed_ids: set[int]) -> None:
    """按登记顺序核对受影响轮次的最终日期，同一次保存可同时调整交易与交付。"""
    if not changed_ids:
        return
    trades: dict[str, OrderEvent] = {}
    for event in events:
        if event.event_type in {"BUY", "SELL"}:
            trades[event.event_type] = event
        elif event.event_type == "DELIVER":
            direction = (event.form_extra or {}).get("delivery_direction")
            if direction not in ("BUY", "SELL"):
                continue  # 旧交付缺失方向时不推测对应交易。
            trade = trades.get(direction)
            if trade is not None and (event.id in changed_ids or trade.id in changed_ids):
                _check_delivery_date(direction, trade.occurred_on, event.occurred_on)


def delivery_voucher(note: str | None) -> str:
    if not isinstance(note, str) or not note.strip():
        raise Validation(
            "DELIVER 必须记录交付凭证说明",
            code=ErrorCode.DELIVERY_CONDITION_UNMET,
            details={"field": "note"},
        )
    return note.strip()


def validate_delivery(
    session: Session, order: Order, *, delivery_direction: str | None,
    occurred_on: date, note: str | None, allow_installment_delivery: bool,
) -> tuple[str, str]:
    direction = (delivery_direction or "SELL").strip().upper()
    if direction not in {"BUY", "SELL"}:
        raise Validation(
            "DELIVER 的 delivery_direction 必须为 BUY 或 SELL",
            details={"field": "delivery_direction", "value": delivery_direction},
        )
    note = delivery_voucher(note)
    # 重开买入或退回再售后，同方向交付只对本轮交易判重。补录日期不改变登记顺序。
    trade = session.execute(select(OrderEvent.id, OrderEvent.occurred_on).where(
        OrderEvent.order_id == order.id, OrderEvent.event_type == direction, OrderEvent.is_posted.is_(True),
    ).order_by(OrderEvent.id.desc()).limit(1)).first()
    delivery_query = select(OrderEvent.id).where(
        OrderEvent.order_id == order.id,
        OrderEvent.event_type == EventType.DELIVER.value,
        OrderEvent.is_posted.is_(True),
        OrderEvent.form_extra["delivery_direction"].as_string() == direction,
    )
    if trade is not None:
        delivery_query = delivery_query.where(OrderEvent.id > trade.id)
    previous_delivery = session.scalar(delivery_query.limit(1))
    if previous_delivery is not None:
        delivery_label = "买号" if direction == "BUY" else "卖号"
        raise Validation(
            f"该订单已经登记过{delivery_label}交付",
            code=ErrorCode.DELIVERY_CONDITION_UNMET,
            details={"delivery_direction": direction},
        )
    installment = session.scalar(
        select(Installment).where(Installment.order_id == order.id, Installment.status != "CANCELLED").order_by(Installment.id.desc())
    )
    if installment is not None:
        if installment.status != "SETTLED":
            raise Validation(
                f"分期合约 {installment.inst_no} 未结清，不能 DELIVER",
                code=ErrorCode.DELIVERY_CONDITION_UNMET,
                details={"inst_no": installment.inst_no, "status": installment.status},
            )
        if not allow_installment_delivery:
            raise Validation("分期 DELIVER 必须通过分期交付流程")
    else:
        if trade is None:
            label = "售出" if direction == "SELL" else "买入"
            delivery_label = "卖号" if direction == "SELL" else "买号"
            raise Validation(
                f"登记{delivery_label}交付前必须先登记{label}",
                code=ErrorCode.DELIVERY_CONDITION_UNMET,
                details={"delivery_direction": direction, "required_event": direction},
            )
        # 普通售出过账即完成，回库、分期终止或重开买入后，历史 SELL 不再可交付。
        if direction == "SELL" and order.status != OrderStatus.COMPLETED.value:
            raise Validation("当前没有有效售出，请重新售出后再登记卖号交付",
                             code=ErrorCode.DELIVERY_CONDITION_UNMET)
        _check_delivery_date(direction, trade.occurred_on, occurred_on)
    return direction, note
