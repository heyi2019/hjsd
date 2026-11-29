"""订单交付事件的校验、写入和状态变更；由已持有订单锁的事件服务调用。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import ErrorCode, Validation
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.core.time import now_second
from app.domain.enums import AccountStatus, AuditAction, EventType, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.business_numbering import event_no as next_event_no


def post_delivery(
    session: Session,
    order: Order,
    *,
    occurred_on: date,
    actor: str,
    delivery_direction: str | None,
    note: str | None,
    bound_phone: str | None,
    bound_phone_owner: str | None,
    form_extra: Mapping[str, Any] | None,
    allow_installment_delivery: bool,
) -> tuple[OrderEvent, None]:
    """`DELIVER`：无金额、无现金流，必须记录交付方向、凭证与账号绑定（A04 / A05）。"""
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
    normalized_bound_phone = bound_phone.strip() if isinstance(bound_phone, str) and bound_phone.strip() else None
    normalized_bound_phone_owner = bound_phone_owner.strip() if isinstance(bound_phone_owner, str) and bound_phone_owner.strip() else None
    latest_sell_id = None
    if direction == "SELL":
        latest_sell_id = session.scalar(
            select(OrderEvent.id).where(
                OrderEvent.order_id == order.id,
                OrderEvent.event_type == EventType.SELL.value,
                OrderEvent.is_posted.is_(True),
            ).order_by(OrderEvent.id.desc()).limit(1)
        )
    delivery_query = select(OrderEvent).where(
        OrderEvent.order_id == order.id,
        OrderEvent.event_type == EventType.DELIVER.value,
        OrderEvent.is_posted.is_(True),
    )
    if latest_sell_id is not None:
        # 撤销后重售仍使用同一订单；按登记顺序区分新旧交易，日期可能被补录。
        delivery_query = delivery_query.where(OrderEvent.id > latest_sell_id)
    previous_delivery = next(
        (
            event
            for event in session.scalars(delivery_query).all()
            if (event.form_extra or {}).get("delivery_direction") == direction
        ),
        None,
    )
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
    event = OrderEvent(
        event_no=next_event_no(
            session,
            order_no=order.order_no,
            order_id=order.id,
            event_type=EventType.DELIVER.value,
        ),
        order_id=order.id,
        event_type=EventType.DELIVER.value,
        amount=Decimal("0"),
        occurred_on=occurred_on,
        pool_id=None,
        is_posted=True,
        posted_at=now_second(),
        note=note,
        form_extra={
            **(dict(form_extra) if form_extra else {}),
            "delivery_direction": direction,
            **({"bound_phone": normalized_bound_phone} if normalized_bound_phone is not None else {}),
            **({"bound_phone_owner": normalized_bound_phone_owner} if normalized_bound_phone_owner is not None else {}),
        } or None,
        created_by=actor,
        updated_by=actor,
    )
    session.add(event)
    if normalized_bound_phone is not None or normalized_bound_phone_owner is not None:
        # 订单详情的买号／卖号交付字段各自独立；只覆盖本次交付实际填写的值。
        order_extra = dict(order.form_extra or {})
        prefix = "sell_" if direction == "SELL" else ""
        if normalized_bound_phone is not None:
            order_extra[f"{prefix}bound_phone"] = normalized_bound_phone
        if normalized_bound_phone_owner is not None:
            order_extra[f"{prefix}bound_phone_owner"] = normalized_bound_phone_owner
        order.form_extra = order_extra
        order.updated_by = actor
        account = session.get(Account, order.account_id) if order.account_id is not None else None
        snapshot = dict(order.account_snapshot or {})
        if not snapshot.get("game_account") and account is not None and account.game_account:
            snapshot.update({
                "game_account": account.game_account,
                "game_type": account.game_type,
                "game_password": account.game_password,
                "channel_region": account.channel_region,
                "has_secondary": account.has_secondary,
                "note": account.note,
            })
        if normalized_bound_phone is not None:
            snapshot["bound_phone"] = normalized_bound_phone
        if normalized_bound_phone_owner is not None:
            snapshot["bound_phone_owner"] = normalized_bound_phone_owner
        if snapshot.get("game_account"):
            order.account_snapshot = snapshot
    if order.account_id is not None and direction == "SELL":
        account = session.get(Account, order.account_id)
        if account is not None:
            if normalized_bound_phone is not None:
                account.bound_phone = normalized_bound_phone
            if account.status == AccountStatus.VOID.value:
                raise Validation(
                    f"账号 {account.stock_no} 已作废，不能登记卖号交付",
                    details={"account_id": account.id, "status": account.status},
                )
            if account.status != AccountStatus.SOLD.value:
                # 正常路径 SELL 事件已把账号置为 SOLD；这里仅为异常数据兜底，
                # 且必须走状态机，禁止直接赋值复活 VOID 终态账号。
                account.status = transition(
                    ACCOUNT_TRANSITIONS, account.status, "SELL", entity="账号"
                )
            account.updated_by = actor
    if direction == "SELL" and order.status != OrderStatus.COMPLETED.value:
        order.status = transition(
            ORDER_TRANSITIONS, order.status, "COMPLETE", entity="订单"
        )
    session.flush()
    record_audit(
        session,
        action=AuditAction.DELIVER_CREATE,
        entity_type="order_event",
        entity_id=event.event_no,
        actor=actor,
        after={"order_no": order.order_no},
    )
    return event, None
