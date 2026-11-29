"""business.orders.router_outputs._shared：订单/事件输出共用的装配与金额原语。"""
from __future__ import annotations

from decimal import Decimal
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.orm import Session, object_session

from app.core.money import to_money
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User
from app.business.orders import schemas
from app.business.orders.output_labels import _selected_operator_label
from app.settings.field_definitions.classification import classification_for_order_type


def _apply_common_output(output: schemas.OrderOut, order: Order) -> schemas.OrderOut:
    """回显订单表单扩展值与账号快照。"""
    # 表单字段自定义值落订单 form_extra 列，读取直接回显（BAS-04-03 历史值可查）。
    output.extra_values = dict(order.form_extra or {})
    classification = classification_for_order_type(order.order_type)
    if classification:
        output.business_mode = classification["business_mode"]
        output.business_type = classification["business_type"]
        output.value_added_service = classification["value_added_service"]
    return output


def _order_output(order: Order) -> schemas.OrderOut:
    """输出订单详情。"""
    output = schemas.OrderOut.model_validate(order)
    db = object_session(order)
    if db is not None:
        from app.business.profit_allocation.rules import rules_for_orders
        rule = rules_for_orders(db, [order]).get(order.id)
        output.profit_rule = rule.rule_type if rule else None
    return _apply_common_output(output, order)


def _operator_names(db: Session, events: Sequence[OrderEvent | Cashflow]) -> dict[int, str]:
    ids = {user_id for event in events for user_id in (event.operator_user_ids or [])}
    if not ids:
        return {}
    users = db.scalars(select(User).where(User.id.in_(ids))).all()
    return {user.id: user.display_name or user.username for user in users}


def cancellable_by_event(events: list[OrderEvent]) -> dict[int, Decimal]:
    """每个事件的可冲销余额：`amount − Σ已冲销 CANCEL`，夹底 0；CANCEL 自身恒 0。

    与 `post_event` 的冲销校验同源（校验挡住超额，这里给前端展示「还能冲多少」）。
    一次遍历累加 CANCEL 再逐事件相减，避免每个事件回查一遍。
    """
    cancelled: dict[int, Decimal] = {}
    for item in events:
        if item.event_type == "CANCEL" and item.offset_event_id is not None:
            cancelled[item.offset_event_id] = cancelled.get(item.offset_event_id, Decimal("0.00")) + to_money(item.amount)
    amounts: dict[int, Decimal] = {}
    for item in events:
        if item.event_type == "CANCEL" or item.source_type == "INSTALLMENT_RECOVERY":
            amounts[item.id] = Decimal("0.00")
            continue
        remaining = to_money(item.amount) - cancelled.get(item.id, Decimal("0.00"))
        amounts[item.id] = remaining if remaining > 0 else Decimal("0.00")
    return amounts


def _event_output(
    event: OrderEvent,
    operator_names: dict[int, str] | None = None,
    cancellable: dict[int, Decimal] | None = None,
) -> schemas.EventOut:
    """把审计字段映射为事件响应字段，避免 ORM 属性名泄漏到 API。"""
    selected_operators = _selected_operator_label(event, operator_names)
    return schemas.EventOut.model_validate(
        {
            "id": event.id,
            "event_no": event.event_no,
            "order_id": event.order_id,
            "event_type": event.event_type,
            "sale_mode": (event.form_extra or {}).get("sale_mode"),
            "operation_type": (event.form_extra or {}).get("operation_type"),
            "rebate_type": (event.form_extra or {}).get("rebate_type"),
            "amount": event.amount,
            "occurred_on": event.occurred_on,
            "pool_id": event.pool_id,
            "offset_event_id": event.offset_event_id,
            "portion": event.portion,
            "delivery_direction": (event.form_extra or {}).get("delivery_direction"),
            "is_posted": event.is_posted,
            "posted_at": event.posted_at,
            "reason": event.reason,
            "operator_user_ids": event.operator_user_ids,
            "note": event.note,
            "form_extra": event.form_extra,
            "created_at": event.created_at,
            # created_by 是审计操作者；业务上的操作人以表单勾选员工为准。
            "operator": selected_operators or "-",
            "cancellable_amount": (cancellable or {}).get(event.id, Decimal("0.00")),
        }
    )
