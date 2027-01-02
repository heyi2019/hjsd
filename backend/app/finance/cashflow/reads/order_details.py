"""订单资金明细读取、返点关联与响应数据组装。"""
from __future__ import annotations

from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from app.core.money import ZERO, to_money
from app.core.security import CurrentUser, PERM_ORDER_EVENT_POST
from app.domain.enums import Direction
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.shared.forms.payment_proof import can_edit_cashflow_proof
from app.shared.orders.order_access import get_order
from app.shared.orders.order_amounts import business_cashflow_filter, can_correct_linked_amount, is_initial_order_cost
from app.shared.orders.rebate_links import rebate_timestamps
from app.shared.operator_display import OperatorDisplay
from .order_editable import editable_rows_for_order


def detail_summary(items: list[dict]) -> dict:
    """对同一次读取中通过业务范围和账户权限过滤的明细计数、求和。"""
    counts = {Direction.IN.value: 0, Direction.OUT.value: 0}
    totals = dict.fromkeys(counts, ZERO)
    for row in items:
        direction = row["direction"]
        counts[direction] += 1
        totals[direction] += to_money(row["amount"])
    return {"count_in": counts[Direction.IN.value], "count_out": counts[Direction.OUT.value],
            "total_in": totals[Direction.IN.value], "total_out": totals[Direction.OUT.value]}


def detail_outputs(session: Session, rows: list[tuple[Cashflow, RebateRecord | None]], user: CurrentUser) -> list[dict]:
    pool_ids = {flow.pool_id for flow, _ in rows}
    names = dict(session.execute(select(Pool.id, Pool.name).where(Pool.id.in_(pool_ids))).all()) if pool_ids else {}
    rebate_times = rebate_timestamps(session, [rebate for _, rebate in rows if rebate is not None])
    labels = OperatorDisplay.load(session, ((flow.operator_user_ids, flow.created_by) for flow, _ in rows))
    return [{
        "pool_name": names[flow.pool_id],
        "can_edit_proof": flow.deleted_at is None and user.has("finance.read") and can_edit_cashflow_proof(
            user, flow.source_type, flow.ledger_type, flow.category, flow.direction, flow.entry_source),
        "id": flow.id, "pool_id": flow.pool_id, "flow_no": flow.flow_no, "kind": "REBATE" if rebate else "MANUAL" if flow.source_type == "MANUAL" else "OTHER",
        "category": "REVERSAL" if flow.source_type == "REVERSAL" else flow.category,
        "rebate_id": rebate.id if rebate else None,
        "note": (rebate.note or "") if rebate else (flow.note or ""),
        "direction": flow.direction, "amount": flow.amount,
        "created_at": rebate_times[rebate.rebate_no] if rebate else flow.created_at.replace(year=flow.occurred_on.year, month=flow.occurred_on.month, day=flow.occurred_on.day),
        "operator_user_ids": flow.operator_user_ids or [],
        "operator": labels.label(flow.operator_user_ids, flow.created_by),
    } for flow, rebate in rows]


def list_details(session: Session, order_id: int, user: CurrentUser, *, scope: Literal["all", "manual"]) -> list[dict]:
    if scope == "manual":
        get_order(session, order_id, user)
        reversal = aliased(Cashflow)
        reversed_flow = select(reversal.id).where(
            reversal.source_type == "REVERSAL", reversal.source_id == Cashflow.flow_no,
        ).correlate(Cashflow).exists()
        flows = session.scalars(select(Cashflow).where(
            Cashflow.order_id == order_id, Cashflow.source_type == "MANUAL",
            Cashflow.entry_source == "ORDER_CASHFLOW", ~reversed_flow,
        ).order_by(Cashflow.id))
        return detail_outputs(session, [(flow, None) for flow in flows if user.can_see_pool(flow.pool_id)], user)
    order = get_order(session, order_id, user)
    flow_rows = session.execute(select(Cashflow, business_cashflow_filter().label("business_visible"))
                                .where(Cashflow.order_id == order_id).order_by(Cashflow.id)).all()
    editable = editable_rows_for_order(session, order_id, user, flows=[flow for flow, _ in flow_rows])
    editable_by_id = {flow.id: rebate for flow, rebate in editable}
    rows = [(flow, editable_by_id.get(flow.id)) for flow, visible in flow_rows if visible and user.can_see_pool(flow.pool_id)]
    result = detail_outputs(session, rows, user)
    reversed_nos = {flow.source_id for flow, _ in flow_rows if flow.source_type == "REVERSAL"}
    for row, (flow, _) in zip(result, rows, strict=True):
        row["amount_only"] = (flow.flow_no not in reversed_nos and
                              (((is_initial_order_cost(order, flow) or (order.order_type == "DG" and flow.category == "SELL"
                                  and user.can_change_action(flow.category) and flow.accounting_attribute == "DG_REVENUE")) and user.has(PERM_ORDER_EVENT_POST))
                               or can_correct_linked_amount(flow, user)))
        row["editable_details"] = row["amount_only"] and (
            is_initial_order_cost(order, flow) or flow.category in {"INSTALLMENT_PAYMENT", "CANCEL", "SELL"})
        if row["id"] not in editable_by_id:
            row["kind"] = "OTHER"
    return result


