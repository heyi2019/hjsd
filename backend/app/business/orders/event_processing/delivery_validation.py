"""订单交付的方向、凭证及业务状态校验。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, Validation
from app.domain.enums import EventType, OrderStatus
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent


def validate_delivery(
    session: Session, order: Order, *, delivery_direction: str | None,
    note: str | None, allow_installment_delivery: bool,
) -> tuple[str, str]:
    direction = (delivery_direction or "SELL").strip().upper()
    if direction not in {"BUY", "SELL"}:
        raise Validation(
            "DELIVER 的 delivery_direction 必须为 BUY 或 SELL",
            details={"field": "delivery_direction", "value": delivery_direction},
        )
    if not isinstance(note, str) or not note.strip():
        raise Validation(
            "DELIVER 必须记录交付凭证说明",
            code=ErrorCode.DELIVERY_CONDITION_UNMET,
            details={"field": "note"},
        )
    note = note.strip()
    latest_sell_id = None
    if direction == "SELL":
        latest_sell_id = session.scalar(
            select(OrderEvent.id).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.SELL.value,
                OrderEvent.is_posted.is_(True),
            ).order_by(OrderEvent.id.desc()).limit(1)
        )
    delivery_query = select(OrderEvent.id).where(
        OrderEvent.order_id == order.id,
        OrderEvent.event_type == EventType.DELIVER.value,
        OrderEvent.is_posted.is_(True),
        OrderEvent.form_extra["delivery_direction"].as_string() == direction,
    )
    if latest_sell_id is not None:
        # 撤销后重售仍使用同一订单；按登记顺序区分新旧交易，日期可能被补录。
        delivery_query = delivery_query.where(OrderEvent.id > latest_sell_id)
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
        required_event = EventType.SELL.value if direction == "SELL" else EventType.BUY.value
        has_required_event = latest_sell_id if direction == "SELL" else session.scalar(
            select(OrderEvent.id).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == required_event,
                OrderEvent.is_posted.is_(True),
            )
        )
        if has_required_event is None:
            label = "售出" if direction == "SELL" else "买入"
            delivery_label = "卖号" if direction == "SELL" else "买号"
            raise Validation(
                f"登记{delivery_label}交付前必须先登记{label}",
                code=ErrorCode.DELIVERY_CONDITION_UNMET,
                details={"delivery_direction": direction, "required_event": required_event},
            )
        # 普通售出过账即完成，回库、分期终止或重开买入后，历史 SELL 不再可交付。
        if direction == "SELL" and order.status != OrderStatus.COMPLETED.value:
            raise Validation("当前没有有效售出，请重新售出后再登记卖号交付",
                             code=ErrorCode.DELIVERY_CONDITION_UNMET)
    return direction, note
