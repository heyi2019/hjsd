"""分期操作的原因和扩展字段校验。"""
from __future__ import annotations
from collections.abc import Mapping
from typing import Any
from app.shared.forms.form_field_rules import validate_form_extra
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import Validation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_value import field_is_required, has_field_value


def configured_reason(session: Session, scope: str, reason: str | None, context: Mapping[str, Any], message: str,
                      *, form_definitions: list[OrderFormField] | None = None) -> str | None:
    if form_definitions is None:
        definition = session.scalar(select(OrderFormField).where(
            OrderFormField.order_type_code == scope, OrderFormField.field_key == "reason",
        ))
    else:
        definition = next((field for field in form_definitions if field.field_key == "reason"), None)
    required = definition is None or (definition.is_active and field_is_required(definition, context))
    if (reason is not None and not isinstance(reason, str)) or (required and not has_field_value(reason)):
        raise Validation(message, details={"field": "reason"})
    return reason.strip() if reason and reason.strip() else None


def merge_form_extra(
    session: Session,
    installment: Installment,
    *,
    scope: str,
    values: Mapping[str, Any] | None,
    context: Mapping[str, Any] | None = None,
    form_definitions: list[OrderFormField] | None = None,
) -> dict[str, Any]:
    checked = validate_form_extra(
        session, order_type_code=scope, values=values, context=context, form_definitions=form_definitions,
        required_preset_keys=("bound_phone", "bound_phone_owner", "note") if scope == "INSTDELIVER" else (),
    )
    if checked:
        installment.form_extra = {**(installment.form_extra or {}), **checked}
    return checked
