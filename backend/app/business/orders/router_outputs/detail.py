"""business.orders.router_outputs.detail：订单详情输出装配。"""
from __future__ import annotations

from collections.abc import Sequence
from collections import defaultdict
import json

from sqlalchemy.orm import Session

from app.business.shared.installment_revision import installment_revision

from app.core.security import CurrentUser, PERM_AUDIT_READ, PERM_FINANCE_READ
from app.shared.orders.rebate_links import REBATE_CORRECTION_REASON
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.business.orders.router_outputs.detail_schema import OrderAuditOut, OrderCashflowOut, OrderDetailOut, OrderInstallmentCancelTarget, OrderInstallmentOut, OrderRebateOut, OrderScheduleOut
from app.settings.attachments.schemas import AttachmentOut
from app.business.orders.router_outputs.output_labels import _selected_operator_label
from app.business.orders.router_outputs.detail_preload import DetailBatch, load_detail_batch
from app.business.orders.router_outputs._shared import (
    _apply_common_output,
    _event_output,
)
from app.business.shared.cancellation.cancellation_model import cancellable_by_event
from app.business.shared.cancellation.installment_cancellation import installment_cancel_block_reason
from app.domain.enums import InstallmentStatus


def _assemble_order_detail(
    order: Order, user: CurrentUser, data: DetailBatch
) -> OrderDetailOut:
    """订单详情统一返回主字段和执行事件，避免前端再拼接隐式查询。"""
    output = OrderDetailOut.model_validate(order)
    _apply_common_output(output, order)
    rule = data.profit_rules.get(order.id)
    output.profit_rule_id = rule.id if rule else None
    output.profit_rule = rule.rule_type if rule else None
    events = data.events.get(order.id, [])
    operator_names = data.operator_names
    cancellable = cancellable_by_event(list(events), data.receipts)
    event_numbers = {event.id: event.event_no for event in events}
    output.events = [
        _event_output(event, operator_names, cancellable).model_copy(update={
            "pool_id": event.pool_id if event.pool_id is None or (user.has(PERM_FINANCE_READ) and user.can_see_pool(event.pool_id)) else None,
            "import_form_extra": json.dumps(event.form_extra or {}, ensure_ascii=False, separators=(",", ":")),
            "import_parent_no": event_numbers.get(parent) if isinstance((parent := (event.form_extra or {}).get("consignment_event_id")), int) and not isinstance(parent, bool) else None,
            "import_sequence": event.id,
            "import_offset_no": event_numbers.get(event.offset_event_id),
            "import_is_posted": "是" if event.is_posted else "否",
            "import_source_type": event.source_type,
            "import_source_id": event.source_id,
        }) for event in events
        if event.event_type not in {"REBATE", "CANCEL"} or (
            user.has(PERM_FINANCE_READ) and (event.event_type != "REBATE" or user.has("rebate.read")) and (user.is_admin or (
                event.pool_id is not None and user.can_see_pool(event.pool_id)
            ) or (event.event_type == "CANCEL" and event.amount == 0))
        )
    ]
    if user.has(PERM_FINANCE_READ) and user.has("finance.detail.read"):
        cashflows = data.cashflows.get(order.id, [])
        pool_codes = data.pool_codes
        rebate_event_times = {event.event_no: event.posted_at or event.created_at
                              for event in events if event.event_type == "REBATE"}

        def cashflow_business_time(flow: Cashflow):
            timestamp = (rebate_event_times.get(flow.source_id) if flow.source_type == "ORDER_EVENT"
                         and flow.category == "REBATE" else None) or flow.created_at
            return timestamp.replace(year=flow.occurred_on.year, month=flow.occurred_on.month, day=flow.occurred_on.day)

        output.events = [event.model_copy(update={"import_pool_code": pool_codes.get(event.pool_id) if event.pool_id is not None else None}) for event in output.events]
        output.cashflows = [
            OrderCashflowOut.model_validate(
                {
                    "flow_no": item.flow_no,
                    "pool_id": item.pool_id,
                    "occurred_on": item.occurred_on,
                    "created_at": cashflow_business_time(item),
                    "reversal_reason": item.reversal_reason,
                    "category": item.category,
                    "import_category": item.category,
                    "direction": item.direction,
                    "amount": item.amount,
                    "source_type": item.source_type,
                    "source_id": item.source_id,
                    "import_source_type": item.source_type,
                    "import_source_id": item.source_id,
                    "entry_source": item.entry_source,
                    "accounting_attribute": item.accounting_attribute,
                    "pool_code": pool_codes.get(item.pool_id),
                    "pool_name": data.pool_names.get(item.pool_id),
                    "note": item.note,
                    "operator": _selected_operator_label(item, operator_names) or "-",
                }
            )
            for item in cashflows if user.can_see_pool(item.pool_id)
        ]
        rebates = data.rebates.get(order.id, []) if user.has("rebate.read") else []
        rebate_times = data.rebate_times
        flows_by_event: dict[str, list[Cashflow]] = defaultdict(list)
        for flow in cashflows:
            if flow.source_type == "ORDER_EVENT" and flow.source_id:
                flows_by_event[flow.source_id].append(flow)
        rebate_pools = {}
        rebate_flow_numbers = {}
        for event in events:
            linked = flows_by_event.get(event.event_no, [])
            if event.source_type == "REBATE" and event.source_id and len(linked) == 1:
                rebate_pools[event.source_id] = pool_codes.get(linked[0].pool_id)
                rebate_flow_numbers[event.source_id] = linked[0].flow_no
        reversed_flow_numbers = {flow.source_id for flow in cashflows if flow.source_type == "REVERSAL"
                                 and flow.reversal_reason == REBATE_CORRECTION_REASON}
        visible_event_numbers = {flow.source_id for flow in cashflows if user.can_see_pool(flow.pool_id)}
        visible_rebate_numbers = {
            event.source_id for event in events
            if event.source_type == "REBATE" and event.event_no in visible_event_numbers
        }
        unrestricted = user.is_admin
        output.rebates = [
            OrderRebateOut.model_validate(
                {
                    "id": item.id,
                    "rebate_no": item.rebate_no,
                    "rebate_type": item.rebate_type,
                    "channel": item.channel,
                    "amount": item.amount,
                    "collected_on": item.collected_on,
                    "collected_at": rebate_times[item.rebate_no],
                    "rebate_status": "REVERSED" if rebate_flow_numbers.get(item.rebate_no) in reversed_flow_numbers else "ACTIVE",
                    "pool_code": rebate_pools.get(item.rebate_no),
                    "note": item.note,
                    "created_at": item.created_at,
                    "operator": item.created_by,
                }
            )
            for item in rebates if unrestricted or item.rebate_no in visible_rebate_numbers
        ]
    installments = data.installments.get(order.id, []) if user.has("installment.read") else []
    # 详情展示保留最新历史。取消操作只认该订单唯一的未取消合约。
    current = next((item for item in installments if item.status != InstallmentStatus.CANCELLED.value), None)
    output.installment_cancel_block_reason = installment_cancel_block_reason(
        order.status, current.status if current else None, current.inst_no if current else None,
    )
    if current is not None and not output.installment_cancel_block_reason:
        output.installment_cancel_target = OrderInstallmentCancelTarget.model_validate(current).model_copy(
            update={"revision": installment_revision(current)},
        )
    installment = installments[0] if installments else None
    if installment is not None:
        output.installment = OrderInstallmentOut.model_validate(installment)
        schedules = data.schedules.get(installment.id, [])
        output.installment_schedule = [
            OrderScheduleOut.model_validate(item) for item in schedules
        ]
    attachment_refs = [("order", order.order_no)]
    attachment_refs.extend(("order_event", event.event_no) for event in events
                           if event.pool_id is None or (user.has(PERM_FINANCE_READ) and user.can_see_pool(event.pool_id)))
    attachment_refs.extend(("installment", item.inst_no) for item in installments)
    if user.has(PERM_FINANCE_READ) and user.has("finance.detail.read"):
        attachment_refs.extend(
            ("cashflow", item.flow_no) for item in cashflows
            if item.pool_id is not None and user.can_see_pool(item.pool_id)
        )
    if attachment_refs:
        attachments = sorted(
            (item for ref in attachment_refs for item in data.attachments.get(ref, [])),
            key=lambda item: (item.created_at, item.id),
        )
        output.attachments = [
            AttachmentOut.model_validate(item)
            for item in attachments
        ]
    if user.has(PERM_AUDIT_READ):
        audit_rows = data.audits.get(order.order_no, [])
        output.audit = [
            OrderAuditOut.model_validate(
                {
                    "id": item.id,
                    "action": item.action,
                    "entity_type": item.entity_type,
                    "entity_id": item.entity_id,
                    "actor": item.actor,
                    "reason": item.reason,
                    "request_id": item.request_id,
                    "occurred_at": item.occurred_at,
                }
            )
            for item in audit_rows
        ]
    return output


def _order_details_output(db: Session, orders: Sequence[Order], user: CurrentUser) -> list[OrderDetailOut]:
    if not orders:
        return []
    if len(orders) > 500:
        return [
            detail
            for start in range(0, len(orders), 500)
            for detail in _order_details_output(db, orders[start:start + 500], user)
        ]
    data = load_detail_batch(db, orders, user)
    return [_assemble_order_detail(order, user, data) for order in orders]
