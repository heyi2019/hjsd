"""客户需求建档、编辑、转单与关闭。"""
from __future__ import annotations

from collections.abc import Mapping
from decimal import Decimal
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import AuditAction, EntityType, LeadStatus, LeadType, SequenceKey
from app.domain.parties import CustomerLead
from app.domain.trade_models.order import Order
from app.shared.audit import record_audit
from app.shared.form_values import _validate_required_extras, set_extra_values
from app.shared.numbering import allocate_number
from app.shared.operation_operators import upsert_operation_operators
from app.shared.scope import owner_scope_filter
from ._common import _UNSET, _normalize_extra_values, _required_text, _validate_owner_id
from .customer_merge import assert_customer_usable
from .leads_queries import get_lead

def create_lead(
    session: Session,
    *,
    customer_id: int,
    request_type: str,
    target: str,
    actor: str,
    budget: Decimal | None = None,
    owner_id: int | None = None,
    note: str | None = None,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    customer = assert_customer_usable(session, customer_id, user=user)
    try:
        LeadType(request_type)
    except ValueError as exc:
        raise Validation(
            f"需求类型必须为 {LeadType.values()}",
            details={"field": "request_type", "value": request_type},
        ) from exc
    target_text = _required_text(target, message="需求目标必填", field="target")
    if budget is not None and to_money(budget) < 0:
        raise Validation("需求预算不能为负数", details={"field": "budget"})
    _validate_owner_id(session, owner_id)
    lead = CustomerLead(
        lead_no=allocate_number(session, SequenceKey.LEAD),
        customer_id=customer.id,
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
        after={"customer_id": customer.id, "request_type": request_type, "target": lead.target,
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
        raise Conflict("已转单或关闭的需求不可编辑", details={"lead_no": lead.lead_no})
    allowed = {"budget", "target", "owner_id", "note"}
    unknown = set(fields) - allowed
    if unknown:
        raise Validation("需求更新字段不受支持", details={"fields": sorted(unknown)})
    before = {
        name: (
            str(getattr(lead, name))
            if isinstance(getattr(lead, name), Decimal)
            else getattr(lead, name)
        )
        for name in fields
    }
    if "target" in fields:
        fields["target"] = _required_text(
            fields["target"], message="需求目标必填", field="target"
        )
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
            **{name: (
                str(getattr(lead, name))
                if isinstance(getattr(lead, name), Decimal)
                else getattr(lead, name)
            )
            for name in fields},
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


def convert_lead(
    session: Session,
    lead_id: int,
    *,
    order_no: str,
    actor: str,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        raise Conflict("只有 OPEN 需求可以转单", details={"lead_no": lead.lead_no})
    normalized_order_no = _required_text(order_no, message="订单编号不能为空", field="order_no").upper()
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    stmt = select(Order).where(Order.order_no == normalized_order_no)
    if scope is not None:
        stmt = stmt.where(scope)
    # 导入撤回先锁订单再检查外部引用；转单持有引用锁至提交，避免关联被并发撤回清空。
    order = session.scalar(stmt.with_for_update(read=True, key_share=True).execution_options(populate_existing=True))
    if order is None:
        raise NotFound("订单不存在", details={"order_no": normalized_order_no})
    before_extras = {key: (lead.form_extra or {}).get(key) for key in (extra_values or {})}
    saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                     values=(extra_values or {}).items(), require_all=True, scope="LEADCONVERT",
                     context={"order_id": normalized_order_no, "order_no": normalized_order_no})
    lead.status = LeadStatus.CONVERTED.value
    lead.converted_order_id = order.id
    lead.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.LEAD_CONVERT,
        entity_type="lead",
        entity_id=lead.lead_no,
        actor=actor,
        before={"extra_values": before_extras} if before_extras else None,
        after={"status": lead.status, "converted_order_no": order.order_no,
               **({"extra_values": saved_extras} if saved_extras else {})},
    )
    upsert_operation_operators(
        session,
        entity_type="lead",
        entity_id=lead.lead_no,
        operation_key="CONVERT",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return lead


def close_lead(
    session: Session,
    lead_id: int,
    *,
    reason: str,
    actor: str,
    user: CurrentUser | None = None,
    extra_values: Mapping[str, Any] | None = None,
    operator_user_ids: list[int] | None = None,
) -> CustomerLead:
    lead = get_lead(session, lead_id, user, for_update=True)
    if lead.status != LeadStatus.OPEN.value:
        raise Conflict("只有 OPEN 需求可以关闭", details={"lead_no": lead.lead_no})
    normalized = _required_text(reason, message="关闭需求必须填写原因", field="reason")
    before_extras = {key: (lead.form_extra or {}).get(key) for key in (extra_values or {})}
    saved_extras = set_extra_values(session, entity_type=EntityType.LEAD.value, entity_id=lead.id,
                     values=(extra_values or {}).items(), require_all=True, scope="LEADCLOSE",
                     context={"reason": normalized})
    lead.status = LeadStatus.CLOSED.value
    lead.closed_reason = normalized
    lead.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.LEAD_CLOSE,
        entity_type="lead",
        entity_id=lead.lead_no,
        actor=actor,
        before={"extra_values": before_extras} if before_extras else None,
        after={"status": lead.status, **({"extra_values": saved_extras} if saved_extras else {})},
        reason=normalized,
    )
    upsert_operation_operators(
        session,
        entity_type="lead",
        entity_id=lead.lead_no,
        operation_key="CLOSE",
        actor=actor,
        operator_user_ids=operator_user_ids,
    )
    return lead
