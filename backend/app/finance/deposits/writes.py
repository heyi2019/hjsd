"""押金写路径：创建、编辑和凭证保留。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.finance.write_revisions import check_deposit_revision
from app.business.orders.participants import require_party_read, resolve_counterparty, resolve_customer_role
from app.core.input_validation import positive_amount
from app.shared.audit import record_audit
from app.core.errors import Conflict, NotFound, PermissionDenied, Validation
from app.core.money import to_money
from app.shared.operation_operators import get_operation_operators, upsert_operation_operators
from app.core.security import PERM_COUNTERPARTY_READ, PERM_DEPOSIT_LINK, CurrentUser
from app.domain.enums import (
    AuditAction,
    CashflowLedgerType,
    CashflowSourceType,
    DepositStatus,
    Direction,
)
from app.domain.foundation import Pool
from app.domain.options import OptionSet
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import Deposit
from app.domain.trade_models.form_config import OrderFormField
from app.settings.field_definitions.pools import assert_pool_usable
from app.shared.orders.order_access import lock_order_reference
from app.shared.forms.form_field_rules import merge_form_extra_for_edit, validate_form_extra
from app.shared.forms.form_field_value import field_is_required
from app.customers.counterparty.counterparties import assert_counterparty_usable
from app.customers.profiles.customer_merge import assert_customer_usable
from app.finance.deposits.deposit_schemas import DepositCounterpartyInput, DepositCustomerInput

from .flows import attach_deposit_proofs, new_deposit_flow
from ._shared import (
    _can_see_pool,
    _deposit_actions,
    _locked_deposit,
    _normalize_ledger_type,
    _out_of_scope_error,
    _source_order_not_found,
)


# --------------------------------------------------------------------- 押金
_PARTY_UNSET = object()


def link_deposit_counterparty(session: Session, deposit_id: int, counterparty_id: int, *, actor: str, user: CurrentUser | None = None) -> Deposit:
    """只补充缺失的合作方，不重写押金或现金流水。"""
    deposit = _locked_deposit(session, deposit_id, user)
    if deposit.counterparty_id is not None:
        if deposit.counterparty_id == counterparty_id:
            return deposit
        raise Conflict("押金已关联合作方，请刷新后核对")
    assert_counterparty_usable(session, counterparty_id)
    deposit.counterparty_id = counterparty_id
    deposit.updated_by = actor
    session.flush()
    record_audit(session, action=AuditAction.DEPOSIT_UPDATE, entity_type="deposit", entity_id=str(deposit.id),
                 actor=actor, before={"counterparty_id": None}, after={"counterparty_id": counterparty_id})
    return deposit


def _validate_party_source(session: Session, code: str, value: str | None, label: str) -> None:
    if not value or not value.strip():
        raise Validation(f"请选择{label}", details={"field": "source"})
    setting = session.scalar(select(OptionSet).where(OptionSet.code == code))
    if not setting or not any(option.get("value") == value and not option.get("disabled") for option in (setting.options or [])):
        raise Validation(f"{label}无效或已停用，请重新选择", details={"field": "source"})


def _deposit_counterparty_id(
    session: Session, ledger_type: str, counterparty_id: int | None,
    draft: DepositCounterpartyInput | None, user: CurrentUser | None, context: Mapping[str, Any],
) -> int | None:
    if draft is not None:
        if counterparty_id is not None:
            raise Validation("合作方只能选择已有档案或填写新建资料", details={"field": "counterparty_id"})
        if user is None:
            raise PermissionDenied("请登录后登记合作方")
        _validate_party_source(session, "SUPPLIER_SOURCE", draft.source, "合作方来源")
        counterparty_id = resolve_counterparty(session, draft, user, update_contacts=False)
    definition = session.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "FUNDDEPOSIT", OrderFormField.field_key == "counterparty_id",
    ))
    required = (ledger_type == CashflowLedgerType.STUDIO.value if definition is None else
                definition.is_active and field_is_required(definition, context))
    if required and counterparty_id is None:
        raise Validation("工作室运营押金必须填写合作方", details={"field": "counterparty_id"})
    return counterparty_id


def _deposit_customer_id(session: Session, draft: DepositCustomerInput, user: CurrentUser | None) -> int:
    if user is None:
        raise PermissionDenied("请登录后登记客户")
    _validate_party_source(session, "CUSTOMER_SOURCE", draft.source, "客户来源")
    resolved = resolve_customer_role(session, draft, user)
    assert resolved is not None
    assert_customer_usable(session, resolved[0], user=user)
    return resolved[0]


def _validate_deposit_input(
    session: Session, *, pool_id: int, amount: Any, ledger_type: str,
    counterparty_id: int | None, source_order_id: int | None, user: CurrentUser | None,
    counterparty_input: DepositCounterpartyInput | None,
    context: Mapping[str, Any],
    current_counterparty_id: int | None = None,
) -> tuple[Decimal, str, Pool, int | None]:
    money = positive_amount(amount, field="amount")
    expected = context.get("expected_release_on")
    if expected is not None and expected < context["paid_on"]:
        raise Validation("预计退回日期不能早于实缴日期", details={"field": "expected_release_on"})
    normalized_ledger_type = _normalize_ledger_type(
        ledger_type, source_order_id=source_order_id
    )
    if not _can_see_pool(user, pool_id):
        raise _out_of_scope_error(pool_id)
    if source_order_id is not None:
        try:
            # 押金只引用订单，沿用读锁避免并发编辑时两次升级为排他锁。
            lock_order_reference(session, source_order_id, user)
        except NotFound as exc:
            raise _source_order_not_found(source_order_id) from exc
    pool = assert_pool_usable(session, pool_id)
    resolved_id = _deposit_counterparty_id(session, normalized_ledger_type, counterparty_id, counterparty_input, user, context)
    # 历史关联可原样保留。改绑或提交新建资料时仍要校验最终引用的档案。
    if resolved_id is not None and (resolved_id != current_counterparty_id or counterparty_input is not None):
        assert_counterparty_usable(session, resolved_id)
    return money, normalized_ledger_type, pool, resolved_id


def create_deposit(
    session: Session,
    *,
    pool_id: int,
    amount: Any,
    paid_on: date,
    actor: str,
    ledger_type: str = CashflowLedgerType.BUSINESS.value,
    counterparty_id: int | None = None,
    customer_id: int | None = None,
    customer_input: DepositCustomerInput | None = None,
    counterparty_input: DepositCounterpartyInput | None = None,
    source_order_id: int | None = None,
    expected_release_on: date | None = None,
    note: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    proof_images: list[str] | None = None,
) -> Deposit:
    require_party_read(user, customer=customer_id is not None, counterparty=counterparty_id is not None)
    if customer_input is not None:
        if customer_id is not None:
            raise Validation("客户只能选择已有档案或填写新建资料", details={"field": "customer_id"})
        customer_id = _deposit_customer_id(session, customer_input, user)
    elif customer_id is not None:
        assert_customer_usable(session, customer_id, user=user)
    money, normalized_ledger_type, pool, counterparty_id = _validate_deposit_input(
        session, pool_id=pool_id, amount=amount, ledger_type=ledger_type,
        counterparty_id=counterparty_id, counterparty_input=counterparty_input, source_order_id=source_order_id, user=user,
        context={**(form_extra or {}), "pool_id": pool_id, "amount": amount, "paid_on": paid_on, "ledger_type": ledger_type,
                 "customer_id": customer_id, "source_order_id": source_order_id, "expected_release_on": expected_release_on, "note": note,
                 "operator_user_ids": operator_user_ids},
    )
    validate_payment_proof(session, "FUNDDEPOSIT", proof_images)
    deposit = Deposit(
        pool_id=pool.id,
        ledger_type=normalized_ledger_type,
        counterparty_id=counterparty_id,
        customer_id=customer_id,
        source_order_id=source_order_id,
        paid_amount=money,
        returned_amount=Decimal("0"),
        lost_amount=Decimal("0"),
        status=DepositStatus.PAID.value,
        paid_on=paid_on,
        expected_release_on=expected_release_on,
        note=note,
        form_extra=validate_form_extra(
            session, order_type_code="FUNDDEPOSIT", values=form_extra,
            context={"pool_id": pool_id, "amount": amount, "paid_on": paid_on,
                     "ledger_type": ledger_type, "counterparty_id": counterparty_id, "customer_id": customer_id,
                     "source_order_id": source_order_id, "expected_release_on": expected_release_on,
                     "note": note, "operator_user_ids": operator_user_ids},
        ) or None,
        created_by=actor,
        updated_by=actor,
    )
    session.add(deposit)
    session.flush()
    hold = new_deposit_flow(
        session, deposit, direction=Direction.OUT.value, category="DEPOSIT_HOLD",
        amount=money, occurred_on=paid_on, note=None, actor=actor,
    )
    session.add(hold)
    session.flush()
    attach_deposit_proofs(session, hold, proof_images, user)
    operation = upsert_operation_operators(
        session,
        entity_type="deposit",
        entity_id=deposit.id,
        operation_key="CREATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=datetime.combine(paid_on, hold.created_at.time()),
    )
    hold.operator_user_ids = list(operation.operator_user_ids)
    record_audit(
        session,
        action=AuditAction.DEPOSIT_CREATE,
        entity_type="deposit",
        entity_id=str(deposit.id),
        actor=actor,
        after={
            "operator_user_ids": list(operation.operator_user_ids), "occurred_on": paid_on.isoformat(),
            "pool_id": hold.pool_id, "flow_no": hold.flow_no, "direction": hold.direction,
            "order_id": source_order_id, "pool": pool.code, "amount": str(money), "customer_id": customer_id,
        },
    )
    session.flush()
    return deposit


def _editable_deposit(
    session: Session,
    deposit_id: int,
    *,
    user: CurrentUser | None = None,
) -> Deposit:
    deposit = _locked_deposit(session, deposit_id, user)
    if "EDIT" not in _deposit_actions(deposit):
        raise Validation(
            "只有未发生退还/损失的押金可编辑",
            details={
                "deposit_id": deposit.id,
                "status": deposit.status,
                "returned_amount": str(deposit.returned_amount),
                "lost_amount": str(deposit.lost_amount),
            },
        )
    return deposit


def update_deposit(
    session: Session,
    deposit_id: int,
    *,
    pool_id: int,
    amount: Any,
    paid_on: date,
    actor: str,
    ledger_type: str = CashflowLedgerType.BUSINESS.value,
    counterparty_id: int | None | object = _PARTY_UNSET,
    customer_id: int | None | object = _PARTY_UNSET,
    customer_input: DepositCustomerInput | None = None,
    counterparty_input: DepositCounterpartyInput | None = None,
    source_order_id: int | None | object = _PARTY_UNSET,
    expected_release_on: date | None | object = _PARTY_UNSET,
    note: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> Deposit:
    deposit = _editable_deposit(session, deposit_id, user=user)
    check_deposit_revision(session, deposit, expected_revision)
    if source_order_id is _PARTY_UNSET:
        source_order_id = deposit.source_order_id if ledger_type == CashflowLedgerType.BUSINESS.value else None
    if expected_release_on is _PARTY_UNSET:
        expected_release_on = deposit.expected_release_on
    if customer_id is _PARTY_UNSET:
        customer_id = deposit.customer_id if customer_input is None else None
    if counterparty_id is _PARTY_UNSET:
        # 有权选择的旧版表单省略合作方表示清空。无查看权的表单缺少字段时必须保留原关联。
        hidden = user is not None and not user.has(PERM_COUNTERPARTY_READ)
        counterparty_id = deposit.counterparty_id if hidden and counterparty_input is None else None
    if user is not None and deposit.counterparty_id is None and (counterparty_id is not None or counterparty_input is not None):
        if not user.has("deposit.link.studio" if deposit.ledger_type == "STUDIO" else PERM_DEPOSIT_LINK) or not user.has(PERM_COUNTERPARTY_READ):
            raise PermissionDenied("无权补关联押金合作方")
    # 原样回填的档案不算重新选择，避免仅改备注时要求额外的查看权。
    require_party_read(
        user,
        customer=customer_id != deposit.customer_id,
        counterparty=counterparty_id != deposit.counterparty_id,
    )
    if customer_input is not None:
        if customer_id is not None:
            raise Validation("客户只能选择已有档案或填写新建资料", details={"field": "customer_id"})
        effective_customer_id = _deposit_customer_id(session, customer_input, user)
    else:
        effective_customer_id = customer_id
    if customer_input is None and effective_customer_id is not None and effective_customer_id != deposit.customer_id:
        assert_customer_usable(session, effective_customer_id, user=user)
    money, normalized_ledger_type, pool, counterparty_id = _validate_deposit_input(
        session, pool_id=pool_id, amount=amount, ledger_type=ledger_type,
        counterparty_id=counterparty_id, counterparty_input=counterparty_input, source_order_id=source_order_id, user=user,
        current_counterparty_id=deposit.counterparty_id,
        context={**(form_extra or {}), "pool_id": pool_id, "amount": amount, "paid_on": paid_on, "ledger_type": ledger_type,
                 "customer_id": effective_customer_id, "source_order_id": source_order_id, "expected_release_on": expected_release_on, "note": note,
                 "operator_user_ids": operator_user_ids},
    )

    holds = session.scalars(
        select(Cashflow).where(
            Cashflow.source_type == CashflowSourceType.DEPOSIT.value,
            Cashflow.source_id == str(deposit.id),
            Cashflow.category == "DEPOSIT_HOLD",
            Cashflow.direction == Direction.OUT.value,
            Cashflow.deleted_at.is_(None),
        ).with_for_update().execution_options(populate_existing=True)
    ).all()
    if len(holds) > 1:
        raise Conflict("存在多笔押金占用流水，请先核对")
    hold = holds[0] if holds else None
    if hold is not None and (hold.pool_id, hold.amount, hold.order_id, hold.ledger_type, hold.occurred_on) != (
            deposit.pool_id, deposit.paid_amount, deposit.source_order_id, deposit.ledger_type, deposit.paid_on):
        raise Conflict("押金与占用流水不一致，请先核对")
    if hold is None:
        raise Validation("押金占用对应流水不存在，无法编辑", details={"deposit_id": deposit.id})

    effective_extra = merge_form_extra_for_edit(
        session, order_type_code="FUNDDEPOSIT", existing=deposit.form_extra, values=form_extra,
    )
    checked_extra = validate_form_extra(
        session, order_type_code="FUNDDEPOSIT",
        values=effective_extra,
        context={"pool_id": pool_id, "amount": amount, "paid_on": paid_on,
                 "ledger_type": ledger_type, "counterparty_id": counterparty_id, "customer_id": effective_customer_id,
                 "source_order_id": source_order_id, "expected_release_on": expected_release_on,
                 "note": note, "operator_user_ids": operator_user_ids},
    )
    before = {
        "flow_no": hold.flow_no, "direction": hold.direction,
        "pool_id": deposit.pool_id,
        "ledger_type": deposit.ledger_type,
        "amount": str(to_money(deposit.paid_amount)),
        "paid_on": deposit.paid_on.isoformat(),
        "counterparty_id": deposit.counterparty_id,
        "customer_id": deposit.customer_id,
        "source_order_id": deposit.source_order_id,
        "expected_release_on": deposit.expected_release_on.isoformat() if deposit.expected_release_on else None,
        "note": deposit.note,
    }
    deposit.pool_id = pool.id
    deposit.ledger_type = normalized_ledger_type
    deposit.counterparty_id = counterparty_id
    deposit.customer_id = effective_customer_id
    deposit.source_order_id = source_order_id
    deposit.paid_amount = money
    deposit.paid_on = paid_on
    deposit.expected_release_on = expected_release_on
    deposit.note = note
    deposit.updated_by = actor
    deposit.form_extra = checked_extra or None

    hold.pool_id = pool.id
    hold.ledger_type = normalized_ledger_type
    if hold.occurred_on != paid_on:
        creation = get_operation_operators(session, entity_type="deposit", entity_id=deposit.id, operation_key="CREATE")
        if creation is not None:
            creation.occurred_at = datetime.combine(paid_on, creation.occurred_at.time())
            creation.updated_by = actor
    hold.occurred_on = paid_on
    hold.amount = money
    hold.order_id = source_order_id
    hold.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.DEPOSIT_UPDATE,
        entity_type="deposit",
        entity_id=str(deposit.id),
        actor=actor,
        before=before,
        after={
            "flow_no": hold.flow_no, "direction": hold.direction,
            "pool_id": deposit.pool_id,
            "ledger_type": deposit.ledger_type,
            "amount": str(money),
            "paid_on": paid_on.isoformat(),
            "counterparty_id": counterparty_id,
            "customer_id": effective_customer_id,
            "source_order_id": source_order_id,
            "expected_release_on": expected_release_on.isoformat() if expected_release_on else None,
            "note": note,
        },
    )
    upsert_operation_operators(
        session,
        entity_type="deposit",
        entity_id=deposit.id,
        operation_key="UPDATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return deposit


def delete_deposit(
    session: Session,
    deposit_id: int,
    *,
    actor: str,
    user: CurrentUser | None = None,
) -> None:
    _locked_deposit(session, deposit_id, user)
    raise Validation("押金不能删除。实际退回时请登记退回，发生损失时请登记损失。", details={"deposit_id": deposit_id})
