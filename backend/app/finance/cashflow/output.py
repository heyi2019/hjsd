"""资金流水响应装配。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.finance.cashflow_schemas import CashflowOut
from app.finance.cashflow.rows import flow_row
from app.shared.user_identity import actor_display_names


def _cashflow_outputs(db: Session, flows: list[dict[str, Any]]) -> list[CashflowOut]:
    numbers = [flow.get("flow_no") for flow in flows]
    operator_ids = {
        user_id for flow in flows
        for user_id in (flow.get("operator_user_ids") or [])
    }
    operator_names = {
        user.id: user.display_name or user.username
        for user in db.scalars(select(User).where(User.id.in_(operator_ids))).all()
    } if operator_ids else {}
    creators = actor_display_names(db, [flow["operator"] for flow in flows if flow.get("operator") and not flow.get("operator_user_ids")])
    reversed_numbers = set(db.scalars(select(Cashflow.source_id).where(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.source_id.in_(numbers),
    )).all()) if numbers else set()
    results = []
    for flow in flows:
        operator_ids = flow.get("operator_user_ids") or []
        operator = "、".join(operator_names.get(user_id, f"用户 {user_id}") for user_id in operator_ids)
        results.append(CashflowOut.model_validate({
            **flow,
            "operator": operator or creators.get(flow.get("operator"), flow.get("operator")),
            "is_reversed": flow["flow_no"] in reversed_numbers,
        }))
    return results


def cashflow_models_out(db: Session, flows: list[Cashflow]) -> list[CashflowOut]:
    """将写路径的流水模型转为同列表一致的明细结构。"""
    order_ids = {flow.order_id for flow in flows if flow.order_id is not None}
    order_numbers = dict(db.execute(select(Order.id, Order.order_no).where(Order.id.in_(order_ids))).all()) if order_ids else {}
    return _cashflow_outputs(db, [flow_row(flow, order_numbers.get(flow.order_id)) for flow in flows])


def cashflow_model_out(db: Session, flow: Cashflow) -> CashflowOut:
    return cashflow_models_out(db, [flow])[0]
