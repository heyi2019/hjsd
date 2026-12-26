"""客户档案状态变更、关联校验及审计。"""
from __future__ import annotations
from collections.abc import Mapping
from typing import Any
from sqlalchemy.orm import Session
from app.shared.audit import record_audit
from app.core.errors import ErrorCode, Validation
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, CustomerStatus, EntityType
from app.domain.parties import Customer
from app.customers.shared.party_fields import _normalize_extra_values
from app.shared.forms.form_values import _validate_extra_values, _validate_required_extras, set_extra_values
from .queries import get_customer


def set_customer_status(
    session: Session,
    customer_id: int,
    status: str,
    *,
    actor: str,
    extra_values: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
) -> Customer:
    customer = get_customer(session, customer_id, user, for_update=True)
    if status not in CustomerStatus.values():
        raise Validation(
            f"客户状态无效，必须为 {CustomerStatus.values()}",
            details={"field": "status", "value": status},
        )
    if status == CustomerStatus.MERGED.value:
        raise Validation(
            "MERGED 只能由合并动作产生", details={"field": "status", "value": status}
        )
    if customer.status == CustomerStatus.MERGED.value:
        raise Validation(
            "已合并客户不可修改状态",
            code=ErrorCode.MERGE_TARGET_INVALID,
            details={"customer_no": customer.customer_no, "status": customer.status},
        )
    extras = _normalize_extra_values(extra_values)
    if customer.status == CustomerStatus.DISABLED.value and extras:
        raise Validation("解除拉黑时不可同时修改客户资料")
    if extras:
        _validate_required_extras(
            session, EntityType.CUSTOMER.value, extras, partial=True
        )
        _validate_extra_values(
            session,
            entity_type=EntityType.CUSTOMER.value,
            entity_id=customer.id,
            values=extras.items(),
        )

    before = customer.status
    customer.status = status
    customer.updated_by = actor
    session.flush()

    saved_extras: dict[str, Any] = {}
    if extras:
        saved_extras = set_extra_values(
            session,
            entity_type=EntityType.CUSTOMER.value,
            entity_id=customer.id,
            values=extras.items(),
        )

    record_audit(
        session,
        action=AuditAction.CUSTOMER_UPDATE,
        entity_type="customer",
        entity_id=customer.customer_no,
        actor=actor,
        before={"status": before},
        after={
            "status": status,
            **({"extra_values": saved_extras} if saved_extras else {}),
        },
    )
    return customer
