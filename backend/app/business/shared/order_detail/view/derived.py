"""订单详情页的业务派生计算。

输入是已经按权限和订单范围装配好的响应对象；这里不访问数据库，保证详情页
所有列表与汇总使用同一份后端口径。
"""
from __future__ import annotations

from typing import TYPE_CHECKING, Any

from app.domain.enums import OrderType
from app.business.shared.listing_state import operation_platform_text

from .extras import build_detail_extras
from .finance_rows import build_finance_rows
from .lifecycle import build_lifecycle
from .operations import build_operation_rows
from .schemas import (
    DetailExecutionRowOut,
    DetailPartyOut,
    OrderDetailViewOut,
)

if TYPE_CHECKING:
    from app.domain.trade_models.form_config import OrderFormField
    from .execution_schemas import AccountExecutionOrderOut

INVENTORY_ORDER_TYPES = frozenset(OrderType.values())

ENTRY_ACTION = {
    OrderType.HS.value: "回收入库",
    OrderType.TH.value: "提号入库",
    OrderType.DG.value: "代挂入库",
}
OPERATION_ACTION = {
    "IMAGE": "作图",
    "DESCRIPTION": "描述",
    "CONSIGNMENT": "上架",
    "UNLIST": "下架",
}


def _event_action(event: Any, order_type: str) -> str:
    if event.event_type == "OPERATE":
        return OPERATION_ACTION.get(event.operation_type, "运营")
    if event.event_type == "SELL":
        return "分期售出" if event.form_extra.get("sale_mode") == "INSTALLMENT" else "全款售出"
    if event.event_type == "BUY":
        return ENTRY_ACTION.get(order_type, "账号入库")
    if event.event_type == "DELIVER":
        return "买号交付" if event.delivery_direction == "BUY" else "卖号交付"
    return "取消" if event.event_type == "CANCEL" else "运营"


def _consignment_platform(order: AccountExecutionOrderOut) -> str:
    for event in order.events:
        if event.event_type == "OPERATE" and event.operation_type == "CONSIGNMENT":
            platform = operation_platform_text(event.operation_type, event.form_extra)
            if platform:
                return platform
    return "-"


def _event_platform(order: AccountExecutionOrderOut, event: Any, has_system_unlisted: bool) -> str:
    if event.event_type == "OPERATE":
        platform = operation_platform_text(event.operation_type, event.form_extra)
        return platform or "-"
    if event.event_type != "CANCEL":
        return "-"
    if order.order_type == OrderType.DG.value:
        return "-"
    scope = order.extra_values.get("platform_unlist_scope")
    if scope == "SYSTEM" or (scope is None and has_system_unlisted):
        return "本系统"
    return _consignment_platform(order)


def _execution_rows(orders: list[AccountExecutionOrderOut]) -> list[DetailExecutionRowOut]:
    has_system_unlisted = any(
        order.order_type == OrderType.DG.value and order.extra_values.get("platform_unlist_scope") == "SYSTEM"
        for order in orders
    )
    rows: list[DetailExecutionRowOut] = []
    for order in orders:
        if order.order_type in INVENTORY_ORDER_TYPES and not any(event.event_type == "BUY" for event in order.events):
            rows.append(DetailExecutionRowOut(
                key=f"{order.order_id}-inventory-entry",
                order_id=order.order_id,
                category="INBOUND",
                action=ENTRY_ACTION.get(order.order_type, "账号入库"),
                occurred_at=order.occurred_at or order.created_at,
                amount=None,
                operator=order.operator or "-",
                operator_user_ids=order.operator_user_ids,
                note="-",
                platform="-",
            ))
        rows.extend(
            DetailExecutionRowOut(
                key=f"{order.order_id}-{event.id}",
                order_id=order.order_id,
                category={"BUY": "INBOUND", "SELL": "OUTBOUND", "DELIVER": "DELIVERY",
                          "CANCEL": "CHANGE"}.get(event.event_type, "OPERATING"),
                action=_event_action(event, order.order_type),
                occurred_at=event.occurred_at,
                amount=event.amount,
                operator=(order.operator or "-") if event.event_type == "BUY" and order.order_type in INVENTORY_ORDER_TYPES else event.operator,
                operator_user_ids=order.operator_user_ids if event.event_type == "BUY" and order.order_type in INVENTORY_ORDER_TYPES else event.operator_user_ids,
                note=event.note or "-",
                platform=_event_platform(order, event, has_system_unlisted),
                event_id=event.id,
            )
            for event in order.events
            if event.event_type != "REBATE"
        )
    return rows


def _parties(orders: list[AccountExecutionOrderOut]) -> list[DetailPartyOut]:
    result: list[DetailPartyOut] = []
    seen: set[str] = set()
    for order in orders:
        parties = [
            *((item, "customer") for item in order.customers),
            *((item, "counterparty") for item in order.counterparties),
        ]
        for party, entity_type in parties:
            key = f"{entity_type}:{party.id}:{party.role}"
            if key in seen: continue
            seen.add(key)
            result.append(DetailPartyOut(id=party.id, display_name=party.display_name, role=party.role, entity_type=entity_type))
    return result



def build_detail_view(
    orders: list[AccountExecutionOrderOut],
    *,
    field_defs_by_type: dict[str, dict[str, OrderFormField]],
    account_description: str | None = None,
    account_images: list[str] | None = None,
    action_model_rebate_nos: set[str] | None = None,
    deposit_loss_flow_nos: set[str] | None = None,
) -> OrderDetailViewOut:
    notes = next((order.note.strip() for order in orders if order.order_type != "DG" and order.note and order.note.strip()), "-")
    return OrderDetailViewOut(
        execution_rows=_execution_rows(orders),
        finance_rows=build_finance_rows(orders, action_model_rebate_nos=action_model_rebate_nos,
                                        deposit_loss_flow_nos=deposit_loss_flow_nos),
        operation_rows=build_operation_rows(orders, account_description=account_description, account_images=account_images),
        lifecycle=build_lifecycle(orders),
        order_notes=notes,
        parties=_parties(orders),
        extras=build_detail_extras(orders, field_defs_by_type),
    )
