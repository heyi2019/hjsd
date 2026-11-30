"""资金流水响应装配。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.finance import schemas


def _cashflow_outputs(db: Session, flows: list) -> list[schemas.CashflowOut]:
    numbers = [flow.get("flow_no") if isinstance(flow, dict) else flow.flow_no for flow in flows]
    operator_ids = {
        user_id for flow in flows
        for user_id in ((flow.get("operator_user_ids") if isinstance(flow, dict) else flow.operator_user_ids) or [])
    }
    operator_names = {
        user.id: user.display_name or user.username
        for user in db.scalars(select(User).where(User.id.in_(operator_ids))).all()
    } if operator_ids else {}
    reversed_numbers = set(db.scalars(select(Cashflow.source_id).where(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.source_id.in_(numbers),
    )).all()) if numbers else set()
    return [_cashflow_out(db, flow, reversed_numbers=reversed_numbers, operator_names=operator_names) for flow in flows]


def _cashflow_out(db: Session, flow: Cashflow | dict[str, Any], *, reversed_numbers: set[str] | None = None, operator_names: dict[int, str] | None = None) -> schemas.CashflowOut:
    def value(key: str):
        if isinstance(flow, dict):
            return flow.get(key)
        if key == "occurred_at":
            return flow.created_at
        return getattr(flow, key)
    category = value("category")
    direction = value("direction")
    order_id = value("order_id")
    # 列表路径的 flow 来自 service 层 outerjoin 出的 dict，order_no 已在其中，
    # 不必再逐行 db.get(Order)（原实现每页多发 N 条 SQL）。非 dict 入参才回查。
    if isinstance(flow, dict):
        order_no = flow.get("order_no")
    else:
        order = db.get(Order, order_id) if order_id else None
        order_no = order.order_no if order else None
    source = value("source_type")
    operator_ids = value("operator_user_ids") or []
    if operator_names is None:
        operator_names = {
            user.id: user.display_name or user.username
            for user in db.scalars(select(User).where(User.id.in_(operator_ids))).all()
        } if operator_ids else {}
    operator = "、".join(operator_names.get(user_id, f"用户 {user_id}") for user_id in operator_ids)
    if not operator:
        operator = (value("operator") or value("created_by")) if isinstance(flow, dict) else flow.created_by
    if reversed_numbers is None:
        reversed_numbers = set(db.scalars(select(Cashflow.source_id).where(
            Cashflow.source_type == CashflowSourceType.REVERSAL.value,
            Cashflow.source_id == value("flow_no"),
        )).all())
    return schemas.CashflowOut(
        id=value("id"),
        flow_no=value("flow_no"),
        pool_id=value("pool_id"),
        occurred_on=value("occurred_on"),
        occurred_at=value("occurred_at"),
        ledger_type=value("ledger_type"),
        accounting_attribute=value("accounting_attribute"),
        category=category,
        direction=direction,
        amount=value("amount"),
        source_type=value("source_type"),
        source_id=value("source_id"),
        is_reversed=value("flow_no") in reversed_numbers,
        reviewed_by=value("reviewed_by"),
        reviewed_at=value("reviewed_at"),
        order_id=order_id,
        order_no=order_no,
        source=source,
        note=value("note"),
        form_extra=value("form_extra"),
        operator=operator,
        operator_user_ids=value("operator_user_ids"),
    )


