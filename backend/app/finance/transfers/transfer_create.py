"""资金账户间划转登记。"""
from __future__ import annotations

from datetime import date
from typing import Any
from uuid import uuid4

from sqlalchemy.orm import Session

from app.shared.forms.payment_proof import validate_payment_proof
from app.core.input_validation import positive_amount
from app.shared.audit import record_audit
from app.core.errors import NotFound, Validation
from app.shared.numbering import allocate_flow_no
from app.shared.operation_operators import upsert_operation_operators
from app.core.security import CurrentUser
from app.domain.enums import AccountingAttribute, AuditAction, CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.shared.forms.form_field_rules import validate_form_extra
from app.settings.field_definitions.pools import assert_pool_usable
from app.settings.attachments.service import create_attachment


def create_transfer(
    session: Session,
    *,
    source_pool_id: int,
    target_pool_id: int,
    amount: Any,
    occurred_on: date,
    actor: str,
    note: str | None = None,
    form_extra: dict[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
    user: CurrentUser | None = None,
    proof_images: list[str] | None = None,
) -> dict[str, Any]:
    """原子生成一出一入的 INTERNAL 流水，完成池间转移且不改变合并现金。"""
    if source_pool_id == target_pool_id:
        raise Validation("转出池与转入池不能相同", details={"pool_id": source_pool_id})
    if user is not None and (
        not user.can_see_pool(source_pool_id) or not user.can_see_pool(target_pool_id)
    ):
        raise NotFound("资金账户不存在", details={"pool_id": source_pool_id})
    money = positive_amount(amount, field="amount")
    source = assert_pool_usable(session, source_pool_id)
    target = assert_pool_usable(session, target_pool_id)
    # 两条流水通过统一来源引用成对关联，流水号按收支方向进入全局序列。
    transfer_id = f"TRF-{uuid4().hex[:20].upper()}"
    validate_payment_proof(session, "FUNDTRANSFER", proof_images)
    common = {
        "source_type": CashflowSourceType.TRANSFER.value,
        "source_id": transfer_id,
        "occurred_on": occurred_on,
        "accounting_attribute": AccountingAttribute.INTERNAL_TRANSFER.value,
        "category": "TRANSFER",
        "amount": money,
        "created_by": actor,
        "updated_by": actor,
        "form_extra": validate_form_extra(
            session, order_type_code="FUNDTRANSFER", values=form_extra,
            context={"source_pool_id": source_pool_id, "target_pool_id": target_pool_id,
                     "amount": amount, "occurred_on": occurred_on, "note": note,
                     "operator_user_ids": operator_user_ids},
        ) or None,
    }
    outgoing = Cashflow(
        flow_no=allocate_flow_no(session, Direction.OUT.value),
        pool_id=source.id,
        direction=Direction.OUT.value,
        note=note,
        **common,
    )
    incoming = Cashflow(
        flow_no=allocate_flow_no(session, Direction.IN.value),
        pool_id=target.id,
        direction=Direction.IN.value,
        note=note,
        **common,
    )
    session.add_all([outgoing, incoming])
    session.flush()
    if proof_images:
        if user is None:
            raise Validation("上传凭证需要有效的登录用户", details={"field": "proof_images"})
        for flow in (outgoing, incoming):
            for index, proof in enumerate(proof_images, 1):
                create_attachment(
                    session,
                    entity_type="cashflow",
                    entity_id=flow.flow_no,
                    file_name=f"划转凭证-{index}",
                    content_type="application/octet-stream",
                    content_base64=proof,
                    user=user,
                    validate_proof_media=True,
                    allow_duplicate=True,
                )
    record_audit(
        session,
        action=AuditAction.TRANSFER_CREATE,
        entity_type="transfer",
        entity_id=transfer_id,
        actor=actor,
        after={
            "source_pool": source.code,
            "target_pool": target.code,
            "amount": str(money),
        },
    )
    operation = upsert_operation_operators(
        session,
        entity_type="transfer",
        entity_id=transfer_id,
        operation_key="CREATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=outgoing.created_at,
    )
    for flow in (outgoing, incoming):
        flow.operator_user_ids = list(operation.operator_user_ids)
    session.flush()
    return {
        "transfer_id": transfer_id,
        "source_pool_id": source.id,
        "target_pool_id": target.id,
        "amount": money,
        "occurred_on": occurred_on,
        "cashflows": [outgoing, incoming],
    }
