"""押金生命周期：退还、没收。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from typing import Any

from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.finance.write_revisions import check_deposit_revision
from app.core.input_validation import positive_amount
from app.shared.audit import record_audit
from app.core.errors import ErrorCode, Validation
from app.core.time import now_second
from app.core.money import to_money
from app.shared.operation_operators import upsert_operation_operators
from app.core.security import CurrentUser
from app.domain.enums import (
    AuditAction,
    Direction,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.shared.forms.form_field_rules import validate_form_extra

from .._common import _text
from .flows import attach_deposit_proofs, new_deposit_flow
from ._shared import (
    _assert_returnable,
    _locked_deposit,
    _outstanding,
    _status_after_loss,
    _status_after_return,
)


def _validate_action_date(deposit: Deposit, occurred_on: date, field: str) -> None:
    if occurred_on < deposit.paid_on:
        raise Validation("操作日期不能早于押金实缴日期", details={"field": field, "paid_on": deposit.paid_on.isoformat()})


def return_deposit(
    session: Session,
    deposit_id: int,
    *,
    amount: Any,
    released_on: date,
    form_extra: Mapping[str, Any] | None = None,
    actor: str,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
    proof_images: list[str] | None = None,
) -> Deposit:
    deposit = _locked_deposit(session, deposit_id, user)
    check_deposit_revision(session, deposit, expected_revision)
    _validate_action_date(deposit, released_on, "released_on")
    _assert_returnable(deposit, "退还")
    money = positive_amount(amount, field="amount")
    outstanding = _outstanding(deposit)
    if money > outstanding:
        raise Validation(
            "退还金额超过未释放余额",
            code=ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE,
            details={"deposit_id": deposit.id, "outstanding": str(outstanding)},
        )

    validate_payment_proof(session, "FUNDRELEASE", proof_images)
    checked_extra = validate_form_extra(
        session, order_type_code="FUNDRELEASE", values=form_extra,
        context={"amount": amount, "released_on": released_on, "operator_user_ids": operator_user_ids},
    )
    deposit.returned_amount = to_money(deposit.returned_amount) + money
    deposit.released_on = released_on
    deposit.status = _status_after_return(deposit)
    deposit.updated_by = actor
    if checked_extra:
        deposit.form_extra = {**(deposit.form_extra or {}), **checked_extra}
    flow = new_deposit_flow(
        session, deposit, direction=Direction.IN.value, category="DEPOSIT_RELEASE",
        amount=money, occurred_on=released_on, note=None, actor=actor,
    )
    # 主记录保留旧版的最近一次扩展字段，每笔退回明细只看该次流水。
    flow.form_extra = checked_extra or None
    session.add(flow)
    session.flush()
    attach_deposit_proofs(session, flow, proof_images, user)
    operation = upsert_operation_operators(
        session,
        entity_type="deposit",
        entity_id=deposit.id,
        operation_key="RELEASE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=datetime.combine(flow.occurred_on, flow.created_at.time()),
    )
    flow.operator_user_ids = list(operation.operator_user_ids)
    record_audit(
        session,
        action=AuditAction.DEPOSIT_RELEASE,
        entity_type="deposit",
        entity_id=str(deposit.id),
        actor=actor,
        after={
            "operator_user_ids": list(operation.operator_user_ids), "occurred_on": flow.occurred_on.isoformat(),
            "flow_no": flow.flow_no, "pool_id": flow.pool_id, "direction": flow.direction,
            "order_id": deposit.source_order_id, "deposit_id": deposit.id,
            "amount": str(flow.amount), "returned": str(to_money(deposit.returned_amount)),
            "form_extra": flow.form_extra,
            "status": deposit.status,
        },
    )
    session.flush()
    return deposit


def cancel_deposit(
    session: Session,
    deposit_id: int,
    *,
    cancelled_on: date,
    reason: str,
    form_extra: Mapping[str, Any] | None = None,
    actor: str,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
) -> Deposit:
    """旧内部调用只返回停用提示，不再产生反向流水。"""
    _locked_deposit(session, deposit_id, user)
    raise Validation("押金取消已下线，历史记录仅供查询")


def lose_deposit(
    session: Session,
    deposit_id: int,
    *,
    amount: Any,
    lost_on: date,
    category: str,
    reason: str,
    form_extra: Mapping[str, Any] | None = None,
    actor: str,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
    proof_images: list[str] | None = None,
) -> Cashflow:
    """把未释放押金转为受控运营费用，押金占用同步减少。"""
    deposit = _locked_deposit(session, deposit_id, user)
    check_deposit_revision(session, deposit, expected_revision)
    _validate_action_date(deposit, lost_on, "lost_on")
    _assert_returnable(deposit, "登记损失")
    text_reason = _text(
        reason,
        field="reason",
        message="押金损失必须填写原因",
        type_message="押金损失必须填写原因",
    )
    label = _text(
        category,
        field="category",
        message="押金损失必须填写费用分类",
        uppercase=True,
        type_message="押金损失必须填写费用分类",
    )
    if label in {"DEPOSIT_HOLD", "DEPOSIT_RELEASE", "DEPOSIT_CANCEL", "DEPOSIT_LOSS", "TRANSFER"}:
        raise Validation("押金损失费用分类不能使用系统分类", details={"field": "category"})
    money = positive_amount(amount, field="amount")
    outstanding = _outstanding(deposit)
    if money > outstanding:
        raise Validation(
            "损失金额超过未释放余额",
            code=ErrorCode.PAYMENT_EXCEEDS_RECEIVABLE,
            details={"deposit_id": deposit.id, "outstanding": str(outstanding)},
        )
    validate_payment_proof(session, "FUNDLOSS", proof_images)
    checked_extra = validate_form_extra(
        session, order_type_code="FUNDLOSS", values=form_extra,
        context={"amount": amount, "lost_on": lost_on, "category": category,
                 "reason": reason, "operator_user_ids": operator_user_ids},
    )
    deposit.lost_amount = to_money(deposit.lost_amount) + money
    deposit.lost_on = lost_on
    deposit.status = _status_after_loss(deposit)
    deposit.updated_by = actor
    flow = new_deposit_flow(
        session, deposit, direction=Direction.OUT.value, category=label,
        amount=money, occurred_on=lost_on, note=None, actor=actor,
    )
    flow.reviewed_by = actor
    flow.reviewed_at = now_second()
    flow.form_extra = checked_extra or None
    session.add(flow)
    session.flush()
    attach_deposit_proofs(session, flow, proof_images, user)
    operation = upsert_operation_operators(
        session,
        entity_type="deposit",
        entity_id=deposit.id,
        operation_key="LOSS",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=datetime.combine(flow.occurred_on, flow.created_at.time()),
    )
    flow.operator_user_ids = list(operation.operator_user_ids)
    record_audit(
        session,
        action=AuditAction.DEPOSIT_LOSS,
        entity_type="deposit",
        entity_id=str(deposit.id),
        actor=actor,
        after={
            "operator_user_ids": list(operation.operator_user_ids), "occurred_on": flow.occurred_on.isoformat(),
            "flow_no": flow.flow_no, "pool_id": flow.pool_id, "direction": flow.direction,
            "order_id": deposit.source_order_id, "deposit_id": deposit.id,
            "amount": str(money),
            "category": label,
            "lost_amount": str(deposit.lost_amount),
            "status": deposit.status,
        },
        reason=text_reason,
    )
    session.flush()
    return flow
