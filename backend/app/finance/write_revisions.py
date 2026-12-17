"""对账相关编辑按原始业务字段比较，忽略显示名称等可变展示信息。"""
from typing import Any

from sqlalchemy.orm import Session

from app.core.write_revision import check_revision, write_revision
from app.shared.operation_operators import list_operation_operators


def studio_revision(row: Any) -> str:
    return write_revision(row.id, row.pool_id, row.occurred_on, row.direction, row.accounting_attribute,
                          row.category, row.amount, row.note, row.operator_user_ids, row.form_extra)


def rebate_revision(row: Any, collected_at: Any) -> str:
    return write_revision(row.id, row.source_order_id, row.amount, collected_at, row.note,
                          row.operator_user_ids, row.form_extra)


def deposit_revision(row: Any, operations: list) -> str:
    operators = sorted((op.operation_key, op.operator_user_ids, op.occurred_at) for op in operations)
    return write_revision(row.id, row.pool_id, row.ledger_type, row.counterparty_id, row.customer_id,
                          row.source_order_id, row.paid_amount, row.paid_on, row.expected_release_on,
                          row.returned_amount, row.lost_amount, row.status, row.note, row.form_extra, operators)


def check_deposit_revision(session: Session, deposit: Any, expected: str | None) -> None:
    if expected is not None:
        operators = list_operation_operators(session, entity_type="deposit", entity_id=deposit.id)
        check_revision(expected, deposit_revision(deposit, operators), "押金记录")
