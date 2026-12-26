"""客户需求建档与编辑。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date
from decimal import Decimal
from hashlib import sha256
from typing import Any
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, PermissionDenied, Validation
from app.core.money import to_money
from app.core.security import CurrentUser, PERM_CUSTOMER_CREATE, PERM_LEAD_CONVERT
from app.domain.enums import AuditAction, EntityType, LeadStatus, LeadType, SequenceKey
from app.domain.parties import Customer, CustomerLead
from app.domain.users import User
from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.shared.audit import record_audit
from app.shared.forms.form_values import _validate_required_extras, set_extra_values
from app.shared.numbering import allocate_number
from app.shared.scope import owner_scope_filter
from app.shared.operation_operators import upsert_operation_operators
from app.shared.forms.form_field_value import field_is_required, has_field_value
from .._common import _UNSET, _normalize_extra_values, _validate_owner_id
from ..profiles.customer_merge import assert_customer_usable
from ..profiles.customer_ops.queries import get_customer
from ..profiles.customer_ops.writes import create_customer
from .lead_assignment import check_followup_assignment
from .leads_queries import get_lead, require_lead_customer_access
from .leads_lifecycle import reassign_lead_order


def resolve_lead_customer(session: Session, draft: Mapping[str, str], user: CurrentUser, *, allow_reuse: bool = True) -> int:
    require_lead_customer_access(user)
    if not user.has(PERM_CUSTOMER_CREATE):
        raise PermissionDenied("当前角色无权新建客户")
    name = draft["display_name"].strip()
    if not name:
        raise Validation("客户名称必填")
    lock_key = int.from_bytes(sha256(f"order-customer:{name}".encode()).digest()[:8], "big", signed=True)
    session.execute(select(func.pg_advisory_xact_lock(lock_key)))
    query = select(Customer).where(Customer.display_name == name)
    scope = owner_scope_filter(Customer.owner_id, user, session)
    if scope is not None:
        query = query.where(scope)
    matches = session.scalars(query.order_by(Customer.id).with_for_update()).all()
    if matches:
        if len(matches) != 1 or matches[0].status != "ACTIVE":
            raise Conflict("存在同名客户，请搜索并选择已有客户")
        if not allow_reuse:
            # 草稿只确认新建。两次提交之间出现同名档案时不能将确认移到另一位客户。
            raise Conflict(f"同名客户 {matches[0].customer_no} 已存在，请搜索并选择已有客户后重新核对订单")
        return matches[0].id
    customer = create_customer(session, display_name=name, source=draft["source"],
        owner_id=None if user.is_admin or user.owner_scope == "ALL" else user.id, actor=user.username)
    return customer.id


def create_lead_with_customer(session: Session, *, customer_input: Mapping[str, str] | None, user: CurrentUser, **values: Any) -> CustomerLead:
    if customer_input is not None and values.get("customer_id") is not None:
        raise Validation("请选择已有客户或新建客户")
    with session.begin_nested():
        if customer_input is not None:
            values["customer_id"] = resolve_lead_customer(session, customer_input, user)
        return create_lead(session, user=user, **values)


def update_lead_with_customer(session: Session, lead_id: int, *, customer_input: Mapping[str, str] | None,
                              conversion: Mapping[str, Any] | None, user: CurrentUser, **values: Any) -> CustomerLead:
    if customer_input is not None and values.get("customer_id") is not None:
        raise Validation("请选择已有客户或新建客户")
    if conversion is not None and not user.has(PERM_LEAD_CONVERT):
        raise PermissionDenied("修改关联订单需要需求转单权限")
    with session.begin_nested():
        if customer_input is not None:
            values["customer_id"] = resolve_lead_customer(session, customer_input, user, allow_reuse=conversion is None)
        if conversion is not None:
            conversion = dict(conversion)
            confirmed_input = conversion.pop("confirmed_customer_input", None)
            if customer_input is not None:
                # 首次询问后新建档案会回滚，重试将分配新 ID。只将同一份已核对的草稿绑定到本次客户。
                conversion["confirmed_customer_id"] = values["customer_id"] if confirmed_input == customer_input else None
        return update_lead(session, lead_id, user=user, conversion=conversion, **values)


def _audit_fields(lead: CustomerLead, fields: Mapping[str, Any]) -> dict[str, Any]:
    """记录修改字段，金额转为审计 JSON 可保存的文本。"""
    values = {name: getattr(lead, name) for name in fields}
    return {name: str(value) if isinstance(value, (Decimal, date)) else value for name, value in values.items()}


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
    followup_user_id: int | None = None,
    next_followup_date: date | None = None,
    budget: Decimal | None = None,
    owner_id: int | None = None,
    note: str | None = None,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    target_text = target.strip() or None if target is not None else None
    _validate_core_fields(session, {**(extra_values or {}), "customer_id": customer_id, "request_type": request_type, "target": target_text, "budget": budget, "owner_id": owner_id, "note": note})
    if customer_id is not None:
        require_lead_customer_access(user)
    customer = assert_customer_usable(session, customer_id, user=user) if customer_id is not None else None
    _validate_request_type(session, request_type)
    if budget is not None and to_money(budget) < 0:
        raise Validation("需求预算不能为负数", details={"field": "budget"})
    check_followup_assignment(session, followup_user_id, owner_id)
    _validate_owner_id(session, owner_id)
    lead = CustomerLead(
        lead_no=allocate_number(session, SequenceKey.LEAD),
        customer_id=customer.id if customer else None,
        request_type=request_type,
        budget=to_money(budget) if budget is not None else None,
        target=target_text,
        followup_user_id=followup_user_id,
        next_followup_date=next_followup_date,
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
               "followup_user_id": followup_user_id, "next_followup_date": next_followup_date.isoformat() if next_followup_date else None,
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
    conversion: Mapping[str, Any] | None = None,
    correction_reason: str | None = None,
    **fields: Any,
) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    assigned_id = fields.get("followup_user_id", lead.followup_user_id)
    owner_id = fields.get("owner_id", lead.owner_id)
    if assigned_id != lead.followup_user_id or (lead.status == LeadStatus.OPEN.value and owner_id != lead.owner_id):
        check_followup_assignment(session, assigned_id, owner_id)
    allowed = {"followup_user_id", "next_followup_date", "customer_id", "request_type", "budget", "target", "owner_id", "note"}
    unknown = set(fields) - allowed
    if unknown:
        raise Validation("需求更新字段不受支持", details={"fields": sorted(unknown)})
    before = _audit_fields(lead, fields)
    if "target" in fields:
        fields["target"] = fields["target"].strip() or None if fields["target"] is not None else None
    previous_customer_id = lead.customer_id
    correction = None
    if "customer_id" in fields and fields["customer_id"] != previous_customer_id:
        require_lead_customer_access(user)
        if previous_customer_id is not None:
            original = get_customer(session, previous_customer_id, user, key_share=True)
            if original.status != "ACTIVE":
                if not user or not user.is_admin:
                    raise PermissionDenied("拉黑客户的需求仅管理员可更正关联")
                correction = (correction_reason or "").strip()
                if lead.status != "OPEN" or not fields["customer_id"] or not correction or conversion:
                    raise Validation("仅开放需求可更正，请选择正常客户并填写更正原因")
        if lead.status == LeadStatus.CONVERTED.value:
            if user is not None and not user.has(PERM_LEAD_CONVERT):
                raise PermissionDenied("更换已转单需求的客户需要需求转单权限")
            if fields["customer_id"] is None:
                raise Validation("已转单需求不能清空客户")
            if conversion is None:
                raise Conflict("更换已转单需求的客户时，请同时核对关联订单")
        if fields["customer_id"] is not None:
            assert_customer_usable(session, fields["customer_id"], user=user)
    if "request_type" in fields and fields["request_type"] != lead.request_type:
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
            **({"correction_reason": correction} if correction else {}),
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
    if conversion is not None:
        reassign_lead_order(session, lead, previous_customer_id=previous_customer_id, user=user, actor=actor, **conversion)
    return lead


def claim_lead(session: Session, lead_id: int, user: CurrentUser) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        raise Conflict("需求已结束，无法认领")
    account = check_followup_assignment(session, user.id, lead.owner_id)
    if not account or not account.is_active or account.username != user.username:
        raise PermissionDenied("请使用本人的在职员工账号认领")
    if lead.followup_user_id == user.id:
        return lead
    if lead.followup_user_id is not None:
        employee = session.get(User, lead.followup_user_id)
        name = employee.display_name if employee else "其他员工"
        raise Conflict(f"该需求已由{name}认领")
    lead.followup_user_id = user.id
    lead.updated_by = user.username
    record_audit(session, action=AuditAction.LEAD_CLAIM, entity_type="lead", entity_id=lead.lead_no,
                 actor=user.username, before={"followup_user_id": None}, after={"followup_user_id": user.id})
    return lead
