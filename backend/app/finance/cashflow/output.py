"""资金流水响应装配。"""
from __future__ import annotations

from typing import Any

from sqlalchemy import and_, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.domain.enums import CashflowSourceType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.domain.payroll import PayrollStatement
from app.finance.shared.cashflow_filters import payroll_flow_links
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


def _payroll_sources(db, flows, show_payroll):
    """按页查询工资关联，冲销复用原笔。无工资权限时只查流水标识。"""
    ids = [flow["id"] for flow in flows if flow.get("ledger_type") == "STUDIO"
           and flow["source_type"] in (CashflowSourceType.MANUAL.value, CashflowSourceType.REVERSAL.value)]
    if not ids:
        return {}
    links = payroll_flow_links()
    original = aliased(Cashflow)
    query = select(Cashflow.id).select_from(Cashflow).outerjoin(original, and_(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        original.team_id.is_not_distinct_from(Cashflow.team_id),
        original.flow_no == Cashflow.source_id,
    )).outerjoin(links, links.c.flow_id == func.coalesce(original.id, Cashflow.id)).where(
        Cashflow.id.in_(ids),
        or_(links.c.payment_id.is_not(None), Cashflow.entry_source == "PAYROLL", original.entry_source == "PAYROLL"),
    )
    if show_payroll:
        query = (query.outerjoin(PayrollStatement, PayrollStatement.id == links.c.statement_id)
                 .outerjoin(User, User.id == PayrollStatement.user_id)
                 .add_columns(PayrollStatement.month, PayrollStatement.user_id, User.display_name, User.username,
                              PayrollStatement.snapshot["user_name"].as_string().label("snapshot_name")))
    return {row.id: row for row in db.execute(query)}


def _cashflow_outputs(db: Session, flows: list[dict[str, Any]], user: CurrentUser | None = None) -> list[CashflowOut]:
    _legacy_transfer_operators(db, flows)
    numbers = [flow["flow_no"] for flow in flows if "is_reversed" not in flow]
    labels = OperatorDisplay.load(db, ((flow.get("operator_user_ids"), flow.get("operator")) for flow in flows))
    reversed_numbers = set(db.scalars(select(Cashflow.source_id).where(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.source_id.in_(numbers),
    )).all()) if numbers else set()
    show_payroll = user is not None and user.has(PERM_PAYROLL_READ) and user.has(PERM_PAYROLL_READ_ALL)
    payroll = _payroll_sources(db, flows, show_payroll)
    results = []
    for flow in flows:
        is_salary = flow.get("entry_source") == "PAYROLL" or flow["id"] in payroll
        pay = payroll.get(flow["id"]) if show_payroll else None
        results.append(CashflowOut.model_validate({
            **flow,
            "entry_source": "PAYROLL" if is_salary else flow.get("entry_source"),
            "note": None if is_salary and user is not None and not show_payroll else flow.get("note"),
            "payroll_month": pay.month.strftime("%Y-%m") if pay and pay.month else None,
            "payroll_user_id": pay.user_id if pay else None,
            "payroll_user_name": (pay.snapshot_name or pay.display_name or pay.username) if pay else None,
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
