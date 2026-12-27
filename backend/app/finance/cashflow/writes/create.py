"""finance.cashflow.writes.create：独立现金流登记。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.core.input_validation import positive_amount
from app.shared.audit import record_audit
from app.core.errors import NotFound, Validation
from app.shared.numbering import CASHFLOW_NUMBER_PATTERN, allocate_flow_no, match_sequence_number
from app.core.security import CurrentUser
from app.domain.enums import (
    AccountingAttribute,
    AuditAction,
    CashflowLedgerType,
    CashflowSourceType,
    Direction,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.finance.attributes import (
    accounting_attribute_for_manual_cashflow,
    assert_order_cost_attribute,
    STUDIO_CAPITAL,
    normalize_cashflow_category,
)
from app.settings.field_definitions.pools import assert_pool_usable
from app.settings.attachments.service import create_attachment
from app.shared.orders.order_access import get_order
from app.shared.forms.form_field_rules import validate_form_extra
from app.finance._common import _text
from app.finance.cashflow.writes.withdrawal import validate_withdrawal
from app.finance.cashflow.writes.studio_validation import normalize_studio_cashflow_fields, validate_studio_category_enabled
from app.shared.operation_operators import validate_optional_operator_ids as _validate_operator_user_ids


def _validate_cashflow_basics(
    session: Session, *, direction: str, category: str, accounting_attribute: str | None,
    order_id: int | None, pool_id: int, user: CurrentUser | None,
) -> tuple[str, str, str, str | None, Any]:
    """校验方向、类别、核算属性与账户/订单权限，返回归一化基础字段与资金账户。"""
    try:
        direction = Direction(direction).value
    except ValueError as exc:
        raise Validation(
            f"direction 必须为 {Direction.values()}", details={"field": "direction"}
        ) from exc
    label = _text(
        category,
        field="category",
        message="category 不能为空",
        uppercase=False,
        type_message="category 必须为文本",
    )
    label = normalize_cashflow_category(label)
    default_accounting_attribute = accounting_attribute_for_manual_cashflow(
        category=label, direction=direction,
        order_attached=order_id is not None,
    )
    requested_accounting_attribute = accounting_attribute
    accounting_attribute = accounting_attribute or default_accounting_attribute
    if accounting_attribute not in AccountingAttribute.values() or accounting_attribute == AccountingAttribute.REVERSAL.value:
        raise Validation("核算属性无效", details={"field": "accounting_attribute"})
    if user is not None and not user.can_see_pool(pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": pool_id})
    if order_id is not None:
        order = get_order(session, order_id, user, for_update=user is not None)
        # 成本科目白名单：回收成本只归 HS、提号成本只归 TH，DG 两者皆禁（其余科目不设限）。
        assert_order_cost_attribute(order.order_type, accounting_attribute)
    pool = assert_pool_usable(session, pool_id, exclusive=label == "利润提取")
    return direction, label, accounting_attribute, requested_accounting_attribute, pool


def _validate_cashflow_source(
    session: Session, *, direction: str, label: str, ledger_type: str,
    source_type: str | None, source_id: str | None, imported_flow_no: str | None,
    order_id: int | None, payroll_generated: bool, entry_source: str | None,
) -> tuple[str, str]:
    """校验账簿类型、来源类型与业务来源约束，返回归一化账簿与来源类型。"""
    try:
        normalized_ledger_type = CashflowLedgerType(ledger_type).value
    except ValueError as exc:
        raise Validation(
            f"ledger_type 必须为 {CashflowLedgerType.values()}",
            details={"field": "ledger_type", "value": ledger_type},
        ) from exc
    try:
        normalized_source_type = CashflowSourceType(
            source_type or CashflowSourceType.MANUAL.value
        ).value
    except ValueError as exc:
        raise Validation(
            f"source_type 必须为 {CashflowSourceType.values()}",
            details={"field": "source_type", "value": source_type},
        ) from exc
    if imported_flow_no is not None:
        prefix = "SR" if direction == Direction.IN.value else "ZC"
        match = match_sequence_number(CASHFLOW_NUMBER_PATTERN, imported_flow_no)
        if normalized_source_type != CashflowSourceType.MANUAL.value or match is None or match.group(1) != prefix:
            raise Validation("导入流水编号或来源无效")
    if normalized_source_type == CashflowSourceType.ORDER_EVENT.value:
        if not source_id:
            raise Validation("订单事件流水必须填写 source_id")
        event = session.scalar(select(OrderEvent).where(OrderEvent.event_no == source_id))
        if event is None or (order_id is not None and event.order_id != order_id):
            raise Validation("资金明细关联的业务事件不存在或不属于该订单")
    elif normalized_source_type == CashflowSourceType.MANUAL.value and source_id is not None:
        raise Validation("手工流水不能填写 source_id")
    if normalized_ledger_type == CashflowLedgerType.STUDIO.value and (
        normalized_source_type != CashflowSourceType.MANUAL.value or order_id is not None
    ):
        raise Validation("工作室运营账簿必须是无订单归属的手工流水")
    if label in STUDIO_CAPITAL and (normalized_ledger_type != CashflowLedgerType.STUDIO.value or payroll_generated):
        raise Validation("资本收支仅允许工作室手工登记")
    if payroll_generated and (entry_source != "PAYROLL" or direction not in (Direction.OUT.value, Direction.IN.value) or normalized_ledger_type != CashflowLedgerType.STUDIO.value
                              or normalized_source_type != CashflowSourceType.MANUAL.value or order_id is not None):
        raise Validation("工资流水来源无效")
    return normalized_ledger_type, normalized_source_type


def _normalize_cashflow_amount(
    session: Session, *, direction: str, label: str, amount: Any,
    accounting_attribute: str, requested_accounting_attribute: str | None,
    normalized_ledger_type: str, payroll_generated: bool, user: CurrentUser | None,
) -> tuple[str, str, str, Any]:
    """按账簿类型归一化金额、方向、类别与核算属性。"""
    if normalized_ledger_type == CashflowLedgerType.STUDIO.value:
        direction, accounting_attribute, label, money = normalize_studio_cashflow_fields(
            direction=direction, accounting_attribute=requested_accounting_attribute,
            category=label, amount=amount,
        )
        if not payroll_generated:
            validate_studio_category_enabled(session, direction, label, user)
    else:
        money = positive_amount(amount, field="amount")
    return direction, accounting_attribute, label, money


def _validate_cashflow_extras(
    session: Session, *, normalized_ledger_type: str, payroll_generated: bool,
    form_extra_scope: str | None, form_extra: Mapping[str, Any] | None,
    form_extra_context: Mapping[str, Any] | None, operator_user_ids: list[int] | None,
    pool_id: int, occurred_on: date, direction: str, accounting_attribute: str,
    requested_accounting_attribute: str | None, category: str, amount: Any,
    note: str | None, imported_flow_no: str | None, entry_source: str | None,
    proof_images: list[str] | None,
) -> tuple[list[int] | None, dict | None]:
    """校验操作人与扩展字段，返回操作人与已校验扩展字段。"""
    operator_ids = _validate_operator_user_ids(session, operator_user_ids)
    scope = "STUDIOEXP" if normalized_ledger_type == CashflowLedgerType.STUDIO.value and not payroll_generated else form_extra_scope
    if scope is None and form_extra is not None:
        raise Validation("独立业务资金流水不支持扩展字段", details={"field": "form_extra"})
    # 仅手工新增表单可上传支付凭证，导入与工资流水不使用该控件。
    manual_proof = scope in {"REFUND", "STUDIOEXP"} and imported_flow_no is None and entry_source != "STUDIO_IMPORT"
    if manual_proof and proof_images:
        validate_payment_proof(session, scope, proof_images)
    checked_extra = (
        validate_form_extra(
            session, order_type_code=scope, values=form_extra,
            context={"pool_id": pool_id, "occurred_on": occurred_on, "direction": direction,
                     "accounting_attribute": requested_accounting_attribute or accounting_attribute,
                     "category": category, "amount": amount, "note": note,
                     "operator_user_ids": operator_ids, **(form_extra_context or {}),
                     "proof_images": len(proof_images) if proof_images else None},
            required_preset_keys=("proof_images",) if manual_proof else (),
        )
        if scope else None
    )
    return operator_ids, checked_extra


def create_cashflow(
    session: Session,
    *,
    pool_id: int,
    occurred_on: date,
    direction: str,
    accounting_attribute: str | None = None,
    category: str,
    amount: Any,
    actor: str,
    ledger_type: str = CashflowLedgerType.BUSINESS.value,
    operator_user_ids: list[int] | None = None,
    order_id: int | None = None,
    source_type: str | None = None,
    source_id: str | None = None,
    note: str | None = None,
    form_extra: Mapping[str, Any] | None = None,
    form_extra_scope: str | None = None,
    form_extra_context: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
    imported_flow_no: str | None = None,
    entry_source: str | None = None,
    payroll_generated: bool = False,
    proof_images: list[str] | None = None,
    proof_scope: str | None = None,
) -> Cashflow:
    """创建一笔独立现金流；独立录入直接入账，业务派生流水不走此入口。"""
    direction, label, accounting_attribute, requested_accounting_attribute, pool = _validate_cashflow_basics(
        session, direction=direction, category=category, accounting_attribute=accounting_attribute,
        order_id=order_id, pool_id=pool_id, user=user,
    )
    normalized_ledger_type, normalized_source_type = _validate_cashflow_source(
        session, direction=direction, label=label, ledger_type=ledger_type,
        source_type=source_type, source_id=source_id, imported_flow_no=imported_flow_no,
        order_id=order_id, payroll_generated=payroll_generated, entry_source=entry_source,
    )
    direction, accounting_attribute, label, money = _normalize_cashflow_amount(
        session, direction=direction, label=label, amount=amount,
        accounting_attribute=accounting_attribute,
        requested_accounting_attribute=requested_accounting_attribute,
        normalized_ledger_type=normalized_ledger_type, payroll_generated=payroll_generated, user=user,
    )
    operator_ids, checked_extra = _validate_cashflow_extras(
        session, normalized_ledger_type=normalized_ledger_type, payroll_generated=payroll_generated,
        form_extra_scope=form_extra_scope, form_extra=form_extra, form_extra_context=form_extra_context,
        operator_user_ids=operator_user_ids, pool_id=pool_id, occurred_on=occurred_on,
        direction=direction, accounting_attribute=accounting_attribute,
        requested_accounting_attribute=requested_accounting_attribute, category=category,
        amount=amount, note=note, imported_flow_no=imported_flow_no,
        entry_source=entry_source, proof_images=proof_images,
    )
    if label == "利润提取":
        validate_withdrawal(session, pool_id=pool.id, amount=money)
    flow = Cashflow(
        flow_no=imported_flow_no or allocate_flow_no(session, direction),
        pool_id=pool.id,
        occurred_on=occurred_on,
        ledger_type=normalized_ledger_type,
        accounting_attribute=accounting_attribute,
        category=label,
        direction=direction,
        amount=money,
        source_type=normalized_source_type,
        source_id=source_id,
        entry_source=entry_source,
        order_id=order_id,
        note=note,
        form_extra=checked_extra or None,
        created_by=actor,
        updated_by=actor,
        operator_user_ids=operator_ids,
    )
    session.add(flow)
    session.flush()
    record_audit(
        session,
        action=AuditAction.CASHFLOW_CREATE,
        entity_type="cashflow",
        entity_id=flow.flow_no,
        actor=actor,
        after={
            "pool_id": pool.id, "flow_no": flow.flow_no, "order_id": flow.order_id,
            "source_id": flow.source_id, "source_type": flow.source_type,
            "entry_source": flow.entry_source, "occurred_on": flow.occurred_on.isoformat(),
            "direction": direction,
            "amount": str(money),
        },
    )
    _write_flow_proofs(session, flow, proof_images=proof_images, proof_scope=proof_scope, actor=actor, user=user)
    return flow


def _write_flow_proofs(
    session: Session,
    flow: Cashflow,
    *,
    proof_images: list[str] | None,
    proof_scope: str | None,
    actor: str,
    user: CurrentUser | None,
) -> None:
    """把录入时附的凭证图写入资金流水附件；无凭证或内部派生调用直接跳过。

    凭证是流水的补充材料，随主记录在同一事务落库。用户缺失（内部派生）时
    不写附件，避免无权限上下文触发附件服务的权限校验。
    """
    if not proof_images:
        return
    if user is None:
        raise Validation("上传凭证需要有效的登录用户", details={"field": "proof_images"})
    for index, proof in enumerate(proof_images, 1):
        create_attachment(
            session,
            entity_type="cashflow",
            entity_id=flow.flow_no,
            file_name=f"支付凭证-{index}",
            content_type="application/octet-stream",
            content_base64=proof,
            user=user,
            validate_proof_media=True,
            proof_scope=proof_scope,
            allow_duplicate=True,
        )
