"""登记资金账户对账与余额快照。"""
from __future__ import annotations

from collections.abc import Iterable
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from app.core.input_validation import non_negative_amount
from app.shared.audit import record_audit
from app.shared.order_amounts import business_cashflow_filter
from app.core.errors import NotFound, Validation
from app.core.money import to_money
from app.shared.operation_operators import upsert_operation_operators
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, Direction, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.shared.form_field_rules import validate_form_extra
from app.settings.field_definitions.pools import assert_pool_usable

from .._common import _text

# --------------------------------------------------------------------- 日对账
def _system_balance_as_of(session: Session, pool_id: int, reconciled_on: date) -> Decimal:
    signed_amount = case(
        (Cashflow.direction == Direction.IN.value, Cashflow.amount),
        else_=-Cashflow.amount,
    )
    conditions = [
            Cashflow.pool_id == pool_id,
            Cashflow.occurred_on <= reconciled_on,
            # 与资金总览 pool_balances 同源：排除押金损失重分类流水，
            # 避免押金损失被重复扣减（FIN-01-05 快照口径前提）。
            business_cashflow_filter(),
        ]
    value = session.scalar(select(func.coalesce(func.sum(signed_amount), 0)).where(*conditions))
    # 账户余额可能因历史支出而低于零，但资金快照本身仍必须能记录它。
    return to_money(value or 0)


def create_reconciliation(
    session: Session,
    *,
    pool_id: int,
    reconciled_on: date,
    account_label: str | None = None,
    statement_balance: Any,
    actor: str,
    unmatched_flow_ids: Iterable[int] | None = None,
    reason: str | None = None,
    note: str | None = None,
    form_extra: dict[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
) -> Reconciliation:
    if user is not None and not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    pool = assert_pool_usable(session, pool_id)
    # 旧客户端可能仍发送账户标签；账户归属和名称均由所选资金池决定。
    if account_label is not None and not isinstance(account_label, str):
        raise Validation("对账账户必须为文本", details={"field": "account_label"})
    statement = non_negative_amount(statement_balance, field="statement_balance")
    # 同账户的对账检查与首次快照写入必须串行；不阻塞流水外键检查。
    pool_name = session.scalar(
        select(Pool.name).where(Pool.id == pool.id).with_for_update(key_share=True)
    )
    duplicate = session.scalar(
        select(Reconciliation.id).where(
            Reconciliation.pool_id == pool.id,
            Reconciliation.reconciled_on == reconciled_on,
        )
    )
    if duplicate is not None:
        raise Validation("同一资金池在同一日期只能对账一次")

    try:
        raw_ids = list(unmatched_flow_ids or [])
    except TypeError as exc:
        raise Validation(
            "未达流水 ID 列表格式无效",
            details={"field": "unmatched_flow_ids"},
        ) from exc
    invalid_ids = [
        flow_id
        for flow_id in raw_ids
        if isinstance(flow_id, bool) or not isinstance(flow_id, int) or flow_id <= 0
    ]
    if invalid_ids:
        raise Validation(
            "未达流水 ID 必须为正整数",
            details={"field": "unmatched_flow_ids", "invalid": invalid_ids},
        )
    if len(raw_ids) != len(set(raw_ids)):
        raise Validation("未达流水不能重复", details={"field": "unmatched_flow_ids"})
    if raw_ids:
        flows = list(
            session.scalars(select(Cashflow).where(Cashflow.id.in_(raw_ids))).all()
        )
        by_id = {flow.id: flow for flow in flows}
        missing = [flow_id for flow_id in raw_ids if flow_id not in by_id]
        if missing:
            raise Validation(
                "未达流水不存在",
                details={"field": "unmatched_flow_ids", "missing": missing},
            )
        invalid = [
            flow.id
            for flow in flows
            if flow.pool_id != pool.id or flow.occurred_on > reconciled_on
        ]
        if invalid:
            raise Validation(
                "未达流水必须属于当前资金账户且不晚于对账日",
                details={"field": "unmatched_flow_ids", "invalid": invalid},
            )

    system_balance = _system_balance_as_of(session, pool.id, reconciled_on)
    difference = to_money(statement - system_balance)
    text_reason = _text(
        reason,
        field="reason",
        message="存在差异时必须填写差异原因",
        required=difference != 0,
        type_message="存在差异时必须填写差异原因",
    )
    item = Reconciliation(
        pool_id=pool.id,
        reconciled_on=reconciled_on,
        account_label=pool_name,
        system_balance=system_balance,
        statement_balance=statement,
        difference=difference,
        status=ReconciliationStatus.RESOLVED.value if difference == 0 else ReconciliationStatus.OPEN.value,
        reason=text_reason or None,
        unmatched_flow_ids=raw_ids,
        note=note,
        form_extra=validate_form_extra(
            session, order_type_code="FUNDRECON", values=form_extra,
            context={"pool_id": pool_id, "reconciled_on": reconciled_on, "account_label": pool_name,
                     "statement_balance": statement_balance, "unmatched_flow_ids": raw_ids,
                     "reason": reason, "note": note, "operator_user_ids": operator_user_ids},
        ) or None,
        created_by=actor,
        updated_by=actor,
    )
    session.add(item)
    session.flush()
    # 已有历史快照时保留原值，新快照取本次对账的系统余额。
    existing_snapshot = session.scalar(
        select(BalanceSnapshot.id).where(
            BalanceSnapshot.pool_id == pool.id,
            BalanceSnapshot.snapshot_on == reconciled_on,
        )
    )
    if existing_snapshot is None:
        session.add(
            BalanceSnapshot(
                pool_id=pool.id,
                snapshot_on=reconciled_on,
                balance=system_balance,
                reconciliation_id=item.id,
                created_by=actor,
                updated_by=actor,
            )
        )
        session.flush()
    record_audit(
        session,
        action=AuditAction.RECONCILIATION_CREATE,
        entity_type="reconciliation",
        entity_id=str(item.id),
        actor=actor,
        after={
            "pool_id": pool.id,
            "reconciled_on": reconciled_on.isoformat(),
            "system_balance": str(system_balance),
            "statement_balance": str(statement),
            "difference": str(difference),
            "status": item.status,
            "unmatched_flow_ids": raw_ids,
        },
        reason=text_reason or None,
    )
    upsert_operation_operators(
        session,
        entity_type="reconciliation",
        entity_id=item.id,
        operation_key="CREATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=item.created_at,
    )
    return item
