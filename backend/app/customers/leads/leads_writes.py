"""客户需求建档与编辑。"""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, EntityType, LeadStatus, LeadType, SequenceKey
from app.domain.parties import CustomerLead
from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.shared.audit import record_audit
from app.shared.form_values import _validate_required_extras, set_extra_values
from app.shared.numbering import allocate_number
from app.shared.operation_operators import upsert_operation_operators
from app.shared.form_field_value import field_is_required, has_field_value
from .._common import _UNSET, _normalize_extra_values, _validate_owner_id
from ..profiles.customer_merge import assert_customer_usable
from .leads_queries import get_lead


def _audit_fields(lead: CustomerLead, fields: Mapping[str, Any]) -> dict[str, Any]:
    """记录修改字段，金额转为审计 JSON 可保存的文本。"""
    values = {name: getattr(lead, name) for name in fields}
    return {name: str(value) if isinstance(value, Decimal) else value for name, value in values.items()}


def _validate_core_fields(session: Session, values: Mapping[str, Any]) -> None:
    definitions = {row.field_key: row for row in session.scalars(select(OrderFormField).where(
        OrderFormField.order_type_code == "LEAD", OrderFormField.field_key.in_(["customer_id", "request_type", "target"]),
    ))}
    for key in ("customer_id", "request_type", "target"):
        definition = definitions.get(key)
        required = definition is None or (definition.is_active and field_is_required(definition, values))
        if required and not has_field_value(values.get(key)):
            raise Validation(f"字段 {definition.label if definition else key} 必填", details={"field": key})


def _validate_request_type(session: Session, request_type: str | None) -> None:
    if request_type is None:
        return
    option_set = session.scalar(select(OptionSet).where(OptionSet.code == "LEAD_TYPE"))
    valid_types = {item.get("value") for item in (option_set.options or []) if not item.get("disabled", False)} if option_set else set(LeadType.values())
    if request_type not in valid_types:
        raise Validation("请选择有效的需求类型", details={"field": "request_type", "value": request_type})


def create_lead(
    session: Session,
    *,
    customer_id: int | None,
    request_type: str | None,
    target: str | None,
    actor: str,
    budget: Decimal | None = None,
    owner_id: int | None = None,
    note: str | None = None,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    target_text = target.strip() or None if target is not None else None
    _validate_core_fields(session, {**(extra_values or {}), "customer_id": customer_id, "request_type": request_type, "target": target_text, "budget": budget, "owner_id": owner_id, "note": note})
    customer = assert_customer_usable(session, customer_id, user=user) if customer_id is not None else None
    _validate_request_type(session, request_type)
    if budget is not None and to_money(budget) < 0:
        raise Validation("需求预算不能为负数", details={"field": "budget"})
    _validate_owner_id(session, owner_id)
    lead = CustomerLead(
        lead_no=allocate_number(session, SequenceKey.LEAD),
        customer_id=customer.id if customer else None,
        request_type=request_type,
        budget=to_money(budget) if budget is not None else None,
        target=target_text,
        owner_id=owner_id,
        note=note,
        status=LeadStatus.OPEN.value,
        created_by=actor,
        updated_by=actor,
    )
    session.add(lead)
    session.flush()
    saved_extras = set_extra_values(
        session,
        entity_type=EntityType.LEAD.value,
        entity_id=lead.id,
        values=(extra_values or {}).items(),
        require_all=True,
        scope="LEAD",
        context={"customer_id": customer_id, "request_type": request_type, "target": target_text,
                 "budget": budget, "owner_id": owner_id, "note": note},
    )
    record_audit(
        session,
        action=AuditAction.LEAD_CREATE,
        entity_type="lead",
        entity_id=lead.lead_no,
        actor=actor,
        after={"customer_id": customer.id if customer else None, "request_type": request_type, "target": lead.target,
               "budget": str(lead.budget) if lead.budget is not None else None,
               "owner_id": lead.owner_id, "note": lead.note, "status": lead.status,
               **({"extra_values": saved_extras} if saved_extras else {})},
    )
    upsert_operation_operators(
        session,
        entity_type="lead",
        entity_id=lead.lead_no,
        operation_key="CREATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
        occurred_at=lead.created_at,
    )
    return lead


def update_lead(
    session: Session,
    lead_id: int,
    *,
    actor: str,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None | object = _UNSET,
    operator_user_ids: list[int] | None = None,
    **fields: Any,
) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        allowed_missing = {key for key in ("customer_id", "request_type", "target") if getattr(lead, key) is None}
        if set(fields) - allowed_missing or extra_values is not _UNSET:
            raise Conflict("已转单或关闭的需求仅可补充缺失资料", details={"lead_no": lead.lead_no})
    allowed = {"customer_id", "request_type", "budget", "target", "owner_id", "note"}
    unknown = set(fields) - allowed
    if unknown:
        raise Validation("需求更新字段不受支持", details={"fields": sorted(unknown)})
    before = _audit_fields(lead, fields)
    if "target" in fields:
        fields["target"] = fields["target"].strip() or None if fields["target"] is not None else None
    if "customer_id" in fields and fields["customer_id"] is not None:
        assert_customer_usable(session, fields["customer_id"], user=user)
    if "request_type" in fields:
        _validate_request_type(session, fields["request_type"])
    _validate_core_fields(session, {**(lead.form_extra or {}), **(extra_values if isinstance(extra_values, Mapping) else {}),
        "customer_id": lead.customer_id, "request_type": lead.request_type, "target": lead.target,
        "budget": lead.budget, "owner_id": lead.owner_id, "note": lead.note, **fields})
    if "budget" in fields and fields["budget"] is not None:
        fields["budget"] = to_money(fields["budget"])
        if fields["budget"] < 0:
            raise Validation("需求预算不能为负数", details={"field": "budget"})
    if "owner_id" in fields:
        _validate_owner_id(session, fields["owner_id"])
    values = _normalize_extra_values(extra_values) if extra_values is not _UNSET else {}
    if values:
        before["extra_values"] = {key: (lead.form_extra or {}).get(key) for key in values}
    _validate_required_extras(
        session, EntityType.LEAD.value, values, partial=True, scope="LEAD",
        context={"customer_id": lead.customer_id, "request_type": lead.request_type,
                 "target": lead.target, "budget": lead.budget, "owner_id": lead.owner_id,
                 "note": lead.note, **(lead.form_extra or {}), **fields},
        changed_fields=fields,
    )
    for name, value in fields.items():
        setattr(lead, name, value)
    lead.updated_by = actor
    session.flush()
    saved_extras = {}
    if extra_values is not _UNSET:
        saved_extras = set_extra_values(
            session,
            entity_type=EntityType.LEAD.value,
            entity_id=lead.id,
            values=values.items(),
            scope="LEAD",
        )
    record_audit(
        session,
        action=AuditAction.LEAD_UPDATE,
        entity_type="lead",
        entity_id=lead.lead_no,
        actor=actor,
        before=before,
        after={
            **_audit_fields(lead, fields),
            **({"extra_values": saved_extras} if saved_extras else {}),
        },
    )
    upsert_operation_operators(
        session,
        entity_type="lead",
        entity_id=lead.lead_no,
        operation_key="UPDATE",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return lead
