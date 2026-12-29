"""business.orders.router_outputs._shared：订单/事件输出共用的装配与金额原语。"""
from __future__ import annotations

from decimal import Decimal
from collections.abc import Iterable
from itertools import batched

from sqlalchemy.orm import Session, object_session

from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.operator_display import employee_names_by_id
from app.business.orders.router_outputs.output_schema import OrderOut
from app.business.orders.event_processing.event_schema import EventOut
from app.business.orders.router_outputs.output_labels import _selected_operator_label
from app.settings.field_definitions.classification import classification_for_order_type


def _apply_common_output(output: OrderOut, order: Order, *, include_password: bool = False) -> OrderOut:
    """补充订单类型对应的业务分类。"""
    if not include_password and output.account_snapshot is not None:
        output.account_snapshot = {k: v for k, v in output.account_snapshot.items() if k != "game_password"}
    classification = classification_for_order_type(order.order_type)
    if classification:
        output.business_mode = classification["business_mode"]
        output.business_type = classification["business_type"]
        output.value_added_service = classification["value_added_service"]
    return output


def _order_output(order: Order) -> OrderOut:
    """输出订单详情。"""
    output = OrderOut.model_validate(order)
    db = object_session(order)
    if db is not None:
        from app.business.profit_allocation.rules.matching import rules_for_orders
        rule = rules_for_orders(db, [order]).get(order.id)
        output.profit_rule_id = rule.id if rule else None
        output.profit_rule = rule.rule_type if rule else None
    return _apply_common_output(output, order)


def _operator_names(
    db: Session, events: Iterable[OrderEvent | Cashflow], *, responsible_ids: Iterable[int] = (),
) -> dict[int, str]:
    """先合并表单、事件和流水中的人员，再按不同员工编号分批读取姓名。"""
    ids = set(responsible_ids)
    for event in events:
        ids.update(event.operator_user_ids or ())
    if len(ids) <= 500:
        return employee_names_by_id(db, ids)
    names = {}
    for batch in batched(ids, 500):
        names.update(employee_names_by_id(db, set(batch)))
    return names


def _event_output(
    event: OrderEvent,
    operator_names: dict[int, str] | None = None,
    cancellable: dict[int, Decimal] | None = None,
) -> EventOut:
    """把审计字段映射为事件响应字段，避免 ORM 属性名泄漏到 API。"""
    selected_operators = _selected_operator_label(event, operator_names)
    return EventOut.model_validate(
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
