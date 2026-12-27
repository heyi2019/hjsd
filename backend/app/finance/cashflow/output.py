"""资金流水响应装配。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.payroll import PayrollPayment, PayrollStatement
from app.domain.users import User
from app.core.security import PERM_PAYROLL_READ, PERM_PAYROLL_READ_ALL, CurrentUser
from app.finance.cashflow.cashflow_schemas import CashflowOut
from app.finance.cashflow.rows import flow_row
from app.shared.operation_operators import list_operation_operators_bulk
from app.shared.operator_display import OperatorDisplay


def _legacy_transfer_operators(db: Session, flows: list[dict[str, Any]]) -> None:
    """旧划转只在操作记录保存经办人。只补齐响应，不回写历史流水。"""
    legacy = [row for row in flows if row.get("source_type") == CashflowSourceType.TRANSFER.value
              and row.get("source_id") and not row.get("operator_user_ids")]
    if not legacy:
        return
    operations = list_operation_operators_bulk(
        db, entity_type="transfer", entity_ids=list({row["source_id"] for row in legacy}),
    )
    for row in legacy:
        records = operations.get(row["source_id"], [])
        # 补录经办人不能覆盖原流水。存在多次动作时只接受时间和创建人都匹配的唯一记录。
        if len(records) == 1 and records[0].operation_key == "CREATE":
            row["operator_user_ids"] = records[0].operator_user_ids
        elif len(records) > 1:
            matches = [item for item in records if item.occurred_at == row.get("occurred_at")
                       and item.created_by == row.get("operator")]
            if len(matches) == 1:
                row["operator_user_ids"] = matches[0].operator_user_ids


def _cashflow_outputs(db: Session, flows: list[dict[str, Any]], user: CurrentUser | None = None) -> list[CashflowOut]:
    _legacy_transfer_operators(db, flows)
    numbers = [flow["flow_no"] for flow in flows if "is_reversed" not in flow]
    labels = OperatorDisplay.load(db, ((flow.get("operator_user_ids"), flow.get("operator")) for flow in flows))
    reversed_numbers = set(db.scalars(select(Cashflow.source_id).where(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.source_id.in_(numbers),
    )).all()) if numbers else set()
    payroll_ids = [flow["id"] for flow in flows if flow.get("entry_source") == "PAYROLL"]
    payroll = {}
    show_payroll = user is not None and user.has(PERM_PAYROLL_READ) and user.has(PERM_PAYROLL_READ_ALL)
    if payroll_ids and show_payroll:
        # 一次读取实发和扣款，发放记录只投影展示所需字段。
        payment_rows = db.execute(
            select(PayrollPayment.cashflow_id, PayrollPayment.deduction_cashflow_id,
                   PayrollStatement.month, PayrollStatement.user_id, User.display_name, User.username)
            .join(PayrollStatement, PayrollStatement.id == PayrollPayment.statement_id)
            .join(User, User.id == PayrollStatement.user_id)
            .where(PayrollPayment.cashflow_id.in_(payroll_ids)
                   | PayrollPayment.deduction_cashflow_id.in_(payroll_ids))
        )
        for payment in payment_rows:
            payroll[payment.cashflow_id] = payment
            if payment.deduction_cashflow_id is not None:
                payroll[payment.deduction_cashflow_id] = payment
    results = []
    for flow in flows:
        pay = payroll.get(flow["id"]) if flow.get("entry_source") == "PAYROLL" else None
        results.append(CashflowOut.model_validate({
            **flow,
            "note": None if flow.get("entry_source") == "PAYROLL" and user is not None and not show_payroll else flow.get("note"),
            "payroll_month": pay.month.strftime("%Y-%m") if pay else None,
            "payroll_user_id": pay.user_id if pay else None,
            "payroll_user_name": (pay.display_name or pay.username) if pay else None,
            "operator": labels.label(flow.get("operator_user_ids"), flow.get("operator")),
            "is_reversed": flow.get("is_reversed", flow["flow_no"] in reversed_numbers),
        }))
    return results


def cashflow_models_out(db: Session, flows: list[Cashflow]) -> list[CashflowOut]:
    """将写路径的流水模型转为同列表一致的明细结构。"""
    order_ids = {flow.order_id for flow in flows if flow.order_id is not None}
    order_numbers = dict(db.execute(select(Order.id, Order.order_no).where(Order.id.in_(order_ids))).all()) if order_ids else {}
    return _cashflow_outputs(db, [flow_row(flow, order_numbers.get(flow.order_id)) for flow in flows])


def cashflow_model_out(db: Session, flow: Cashflow) -> CashflowOut:
    return cashflow_models_out(db, [flow])[0]
