"""订单交付事件的校验、写入和状态变更；由已持有订单锁的事件服务调用。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.core.time import now_second
from app.domain.enums import AccountStatus, AuditAction, EventType, OrderStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.business_numbering import event_no as next_event_no
from .delivery_validation import validate_delivery


def post_delivery(
    session: Session,
    order: Order,
    *,
    occurred_on: date,
    actor: str,
    delivery_direction: str | None,
    operator_user_ids: list[int] | None,
    note: str | None,
    bound_phone: str | None,
    bound_phone_owner: str | None,
    form_extra: Mapping[str, Any] | None,
    allow_installment_delivery: bool,
) -> tuple[OrderEvent, None]:
    """`DELIVER`：无金额、无现金流，必须记录交付方向、凭证与账号绑定（A04 / A05）。"""
    direction, note = validate_delivery(
        session, order, delivery_direction=delivery_direction, occurred_on=occurred_on, note=note,
        allow_installment_delivery=allow_installment_delivery,
    )
    normalized_bound_phone = bound_phone.strip() if isinstance(bound_phone, str) and bound_phone.strip() else None
    normalized_bound_phone_owner = bound_phone_owner.strip() if isinstance(bound_phone_owner, str) and bound_phone_owner.strip() else None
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
        operator_user_ids=operator_user_ids,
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
