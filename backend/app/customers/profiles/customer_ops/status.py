"""客户档案状态变更、关联校验及审计。"""
from __future__ import annotations
from collections.abc import Mapping
from typing import Any
from sqlalchemy.orm import Session
from app.core.errors import ErrorCode, Validation
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, CustomerStatus, EntityType
from app.domain.parties import Customer
from app.customers.shared.party_fields import _normalize_extra_values
from app.shared.forms.form_values import _validate_extra_values, _validate_required_extras
from .changes import lock_customer_for_change, save_customer_change


def set_customer_status(
    session: Session,
    customer_id: int,
    status: str,
    *,
    actor: str,
    extra_values: Mapping[str, Any] | None = None,
    user: CurrentUser | None = None,
    expected_revision: str | None = None,
) -> Customer:
    customer = lock_customer_for_change(session, customer_id, user, expected_revision)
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

    before = {"status": customer.status}
    customer.status = status
    action = AuditAction.CUSTOMER_UPDATE
    return save_customer_change(
        session, customer, actor=actor, action=action, before=before, extras=extras,
    )
