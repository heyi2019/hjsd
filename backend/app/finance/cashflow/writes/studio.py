"""工作室手工收支的编辑、删除与审计。"""
from __future__ import annotations
from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.write_revision import check_revision
from app.finance.write_revisions import studio_revision
from app.shared.audit import record_audit
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.core.time import now_second
from app.domain.enums import AuditAction, CashflowLedgerType, CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.finance.shared.cashflow_filters import payroll_flow_filter
from app.finance.attributes import MANUAL_EXCLUDED_CATEGORIES, STUDIO_EXPENSE_ATTRIBUTE, STUDIO_INCOME_ATTRIBUTE
from app.settings.field_definitions.pools import assert_pool_usable
from app.shared.forms.form_field_rules import merge_form_extra_for_edit, validate_form_extra
from app.shared.operation_operators import validate_optional_operator_ids
from app.finance.cashflow.writes._shared import _get_cashflow
from app.finance.cashflow.cashflow_schemas import StudioCashflowDeleteExpected

from .withdrawal import validate_withdrawal
from .studio_validation import check_capital, normalize_studio_cashflow_fields, validate_studio_category_enabled


def _assert_editable_studio_cashflow(
    session: Session,
    cashflow_id: int,
    user: CurrentUser | None,
    *,
    action: str,
) -> Cashflow:
    flow = _get_cashflow(session, cashflow_id, user)
    if session.scalar(select(payroll_flow_filter()).where(Cashflow.id == flow.id)):
        raise Validation("工资发放流水已锁定，不可更改", details={"cashflow_id": flow.id})
    if (
        flow.ledger_type != CashflowLedgerType.STUDIO.value
        or flow.order_id is not None
        or flow.source_type != CashflowSourceType.MANUAL.value
        or flow.category in MANUAL_EXCLUDED_CATEGORIES
        or not (
            (flow.direction == Direction.OUT.value and flow.accounting_attribute == STUDIO_EXPENSE_ATTRIBUTE)
            or (flow.direction == Direction.IN.value and flow.accounting_attribute == STUDIO_INCOME_ATTRIBUTE)
        )
    ):
        raise Validation(f"仅工作室手工收支可{action}", details={"cashflow_id": flow.id})
    if session.scalar(
        select(Cashflow.id).where(
            Cashflow.source_type == CashflowSourceType.REVERSAL.value,
            Cashflow.source_id == flow.flow_no,
        )
    ):
        raise Validation(f"已冲销的工作室收支不能{action}", details={"cashflow_id": flow.id})
    check_capital(flow.direction, flow.category, user)
    return flow


def _studio_audit_values(flow: Cashflow) -> dict[str, Any]:
    return {
        "pool_id": flow.pool_id,
        "occurred_on": flow.occurred_on.isoformat(),
        "direction": flow.direction,
        "accounting_attribute": flow.accounting_attribute,
        "category": flow.category,
        "amount": str(to_money(flow.amount)),
        "note": flow.note,
        "operator_user_ids": flow.operator_user_ids,
    }


_NOTE_UNSET = object()


def update_cashflow(
    session: Session,
    cashflow_id: int,
    *,
    pool_id: int,
    occurred_on: date,
    direction: str,
    accounting_attribute: str | None = None,
    category: str,
    amount: Any,
    note: str | None | object = _NOTE_UNSET,
    operator_user_ids: list[int] | None = None,
    form_extra: Mapping[str, Any] | None = None,
    actor: str,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> Cashflow:
    flow = _assert_editable_studio_cashflow(session, cashflow_id, user, action="编辑")
    check_revision(expected_revision, studio_revision(flow), "工作室收支")
    if note is _NOTE_UNSET:
        note = flow.note
    if user is not None and not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    (
        normalized_direction,
        normalized_accounting_attribute,
        label,
        money,
    ) = normalize_studio_cashflow_fields(
        direction=direction,
        accounting_attribute=accounting_attribute,
        category=category,
        amount=amount,
    )
    pool = assert_pool_usable(session, pool_id, exclusive=label == "利润提取")
    if normalized_direction != flow.direction or label != flow.category:
        validate_studio_category_enabled(session, normalized_direction, label, user)
    operator_ids = validate_optional_operator_ids(session, operator_user_ids)
    effective_extra = merge_form_extra_for_edit(
        session, order_type_code="STUDIOEXP", existing=flow.form_extra, values=form_extra,
    )
    checked_extra = validate_form_extra(
        session, order_type_code="STUDIOEXP", values=effective_extra,
        context={"pool_id": pool_id, "occurred_on": occurred_on, "direction": direction,
                 "accounting_attribute": accounting_attribute or normalized_accounting_attribute,
                 "category": category, "amount": amount, "note": note,
                 "operator_user_ids": operator_user_ids},
    )
    if label == "利润提取":
        validate_withdrawal(session, pool_id=pool.id, amount=money, exclude_flow_id=flow.id)
    before = _studio_audit_values(flow)
    flow.pool_id = pool.id
    flow.occurred_on = occurred_on
    flow.direction = normalized_direction
    flow.accounting_attribute = normalized_accounting_attribute
    flow.category = label
    flow.amount = money
    flow.note = note
    if operator_ids is not None:
        flow.operator_user_ids = operator_ids
    flow.form_extra = checked_extra or None
    flow.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.CASHFLOW_UPDATE,
        entity_type="cashflow",
        entity_id=flow.flow_no,
        actor=actor,
        before=before,
        after=_studio_audit_values(flow),
    )
    return flow


def delete_cashflow(
    session: Session,
    cashflow_id: int,
    *,
    expected: StudioCashflowDeleteExpected,
    expected_revision: str | None = None,
    actor: str,
    user: CurrentUser | None = None,
) -> None:
    flow = _assert_editable_studio_cashflow(session, cashflow_id, user, action="删除")
    check_revision(expected_revision, studio_revision(flow), "工作室收支")
    if (
        flow.pool_id != expected.pool_id
        or flow.occurred_on != expected.occurred_on
        or flow.direction != expected.direction
        or flow.amount != expected.amount
    ):
        raise Conflict("工作室收支已被修改，请刷新后重新确认删除", code=ErrorCode.VERSION_CONFLICT)
    flow.deleted_at = now_second()
    flow.updated_by = actor
    record_audit(
        session,
        action=AuditAction.CASHFLOW_DELETE,
        entity_type="cashflow",
        entity_id=flow.flow_no,
        actor=actor,
        before=_studio_audit_values(flow),
        after={"deleted_at": flow.deleted_at.isoformat()},
    )
