"""订单资金明细读取、返点关联与响应数据组装。"""
from __future__ import annotations

from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from app.core.security import CurrentUser
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.users import User
from app.shared.order_access import get_order
from app.shared.order_amounts import business_cashflow_filter
from app.shared.rebate_links import rebate_timestamps
from app.shared.user_identity import actor_display_names
from .order_editable import editable_rows_for_order


def detail_outputs(session: Session, rows: list[tuple[Cashflow, RebateRecord | None]]) -> list[dict]:
    rebate_times = rebate_timestamps(session, [rebate for _, rebate in rows if rebate is not None])
    ids = {operator for flow, _ in rows for operator in flow.operator_user_ids or []}
    creators = {flow.created_by for flow, _ in rows if not flow.operator_user_ids and flow.created_by}
    users = list(session.scalars(select(User).where(User.id.in_(ids)))) if ids else []
    names = {user.id: user.display_name or user.username for user in users}
    creator_names = actor_display_names(session, list(creators))
    return [{
        "id": flow.id, "pool_id": flow.pool_id, "flow_no": flow.flow_no, "kind": "REBATE" if rebate else "MANUAL" if flow.source_type == "MANUAL" else "OTHER",
        "category": "REVERSAL" if flow.source_type == "REVERSAL" else flow.category,
        "rebate_id": rebate.id if rebate else None,
        "note": ("买号返点" if rebate.rebate_type == "BUY" else "卖号返点") if rebate else (flow.note or ""),
        "direction": flow.direction, "amount": flow.amount,
        "created_at": rebate_times[rebate.rebate_no] if rebate else flow.created_at.replace(year=flow.occurred_on.year, month=flow.occurred_on.month, day=flow.occurred_on.day),
        "operator_user_ids": flow.operator_user_ids or [],
        "operator": "、".join(names.get(id, f"用户 {id}") for id in flow.operator_user_ids or []) or creator_names.get(flow.created_by, flow.created_by),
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
        return detail_outputs(session, [(flow, None) for flow in flows if user.can_see_pool(flow.pool_id)])
    get_order(session, order_id, user)
    flow_rows = session.execute(select(Cashflow, business_cashflow_filter().label("business_visible"))
                                .where(Cashflow.order_id == order_id).order_by(Cashflow.id)).all()
    editable = editable_rows_for_order(session, order_id, user, flows=[flow for flow, _ in flow_rows])
    editable_by_id = {flow.id: rebate for flow, rebate in editable}
    rows = [(flow, editable_by_id.get(flow.id)) for flow, visible in flow_rows if visible and user.can_see_pool(flow.pool_id)]
    result = detail_outputs(session, rows)
    for row in result:
        if row["id"] not in editable_by_id:
            row["kind"] = "OTHER"
    return result


