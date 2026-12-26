"""customers.counterparties：合作方档案与合作方参与方校验。

规则来源：BAS-02-05。停用后不可参与新订单，历史参与关系不物理删除。
"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.input_validation import required_bool, required_text
from app.shared.audit import record_audit
from app.core.errors import ErrorCode, NotFound, Validation
from app.shared.numbering import allocate_number
from app.domain.enums import (
    AuditAction,
    CounterpartyStatus,
    EntityType,
    SequenceKey,
)
from app.domain.parties import Counterparty
from app.domain.options import OptionSet
from app.shared.options.option_status import reject_disabled_options

from ..shared.party_fields import _UNSET, _normalize_extra_values
from app.shared.forms.form_values import _validate_required_extras, set_extra_values

def _validate_option_enabled(session: Session, code: str, value: str | None, label: str) -> None:
    if value:
        reject_disabled_options(
            session, code, (value,), field="type" if code == "COUNTERPARTY_TYPE" else "source",
            message=f"{label}已停用，请重新选择",
        )


def _validate_counterparty_type(session: Session, type: str) -> None:
    types = session.scalar(select(OptionSet).where(OptionSet.code == "COUNTERPARTY_TYPE").with_for_update().execution_options(populate_existing=True))
    allowed = {item.get("value") for item in types.options or []} if types is not None else {"PEER", "SUPPLIER", "PLATFORM"}
    if type not in allowed:
        raise Validation("合作方类型无效，请重新选择", details={"field": "type", "value": type})

    _validate_option_enabled(session, "COUNTERPARTY_TYPE", type, "合作方类型")


# --------------------------------------------------------------------- 合作方
def create_counterparty(
    session: Session,
    *,
    display_name: str,
    type: str,
    actor: str,
    contact_name: str | None = None,
    phone: str | None = None,
    wechat: str | None = None,
    qq: str | None = None,
    source: str | None = None,
    note: str | None = None,
    extra_values: Mapping[str, Any] | None = None,
) -> Counterparty:
    name = required_text(
        display_name, message="合作方名称必填", field="display_name"
    )
    _validate_counterparty_type(session, type)
    _validate_option_enabled(session, "SUPPLIER_SOURCE", source, "供货方来源")
    counterparty = Counterparty(
        counterparty_no=allocate_number(session, SequenceKey.COUNTERPARTY),
        display_name=name,
        type=type,
        contact_name=contact_name,
        phone=phone,
        wechat=wechat,
        qq=qq,
        source=source,
        note=note,
        status=CounterpartyStatus.ACTIVE.value,
        created_by=actor,
        updated_by=actor,
    )
    session.add(counterparty)
    session.flush()
    set_extra_values(
        session,
        entity_type=EntityType.COUNTERPARTY.value,
        entity_id=counterparty.id,
        values=(extra_values or {}).items(),
        require_all=True,
        context={"display_name": name, "type": type, "contact_name": contact_name, "phone": phone,
                 "wechat": wechat, "qq": qq, "source": source, "note": note},
    )
    record_audit(
        session,
        action=AuditAction.CUSTOMER_CREATE,
        entity_type="counterparty",
        entity_id=counterparty.counterparty_no,
        actor=actor,
        after={"display_name": name, "type": type},
    )
    return counterparty


def get_counterparty(session: Session, counterparty_id: int, *, for_share: bool = False, for_update: bool = False) -> Counterparty:
    item = (session.scalar(select(Counterparty).where(Counterparty.id == counterparty_id)
                           .with_for_update(read=for_share and not for_update).execution_options(populate_existing=True))
            if for_share or for_update else session.get(Counterparty, counterparty_id))
    if item is None:
        raise NotFound(
            f"合作方 {counterparty_id} 不存在", details={"counterparty_id": counterparty_id}
        )
    return item


def update_counterparty(
    session: Session,
    counterparty_id: int,
    *,
    actor: str,
    extra_values: Mapping[str, Any] | None | object = _UNSET,
    **fields: Any,
) -> Counterparty:
    item = get_counterparty(session, counterparty_id, for_update=True)
    if item.status == CounterpartyStatus.MERGED.value:
        raise Validation("已合并的合作方不能修改")
    if item.status == CounterpartyStatus.DISABLED.value:
        raise Validation("已拉黑合作方只读，请先解除拉黑")
    allowed_fields = {
        "display_name", "type", "contact_name", "phone", "wechat", "qq", "source", "note",
    }
    for name in fields:
        if name not in allowed_fields:
            raise Validation("合作方更新字段不受支持", details={"field": name})

    if "type" in fields:
        fields["type"] = required_text(fields["type"], message="合作方类型必填", field="type")
        if fields["type"] != item.type:
            _validate_counterparty_type(session, fields["type"])

    if "source" in fields and fields["source"] != item.source:
        _validate_option_enabled(session, "SUPPLIER_SOURCE", fields["source"], "供货方来源")

    normalized_fields: dict[str, Any] = {}
    for name, value in fields.items():
        if name == "display_name":
            if not isinstance(value, str) or not value.strip():
                raise Validation("合作方名称不能清空", details={"field": name})
            value = value.strip()
        normalized_fields[name] = value
    values = _normalize_extra_values(extra_values) if extra_values is not _UNSET else {}
    _validate_required_extras(
        session, EntityType.COUNTERPARTY.value, values, partial=True,
        context={**{key: getattr(item, key) for key in allowed_fields}, "type": item.type,
                 **(item.form_extra or {}), **normalized_fields},
        changed_fields=normalized_fields,
    )
    before = {name: getattr(item, name) for name in normalized_fields}
    if values:
        before["extra_values"] = {key: (item.form_extra or {}).get(key) for key in values}
    for name, value in normalized_fields.items():
        setattr(item, name, value)
    item.updated_by = actor
    session.flush()
    saved_extras = {}
    if extra_values is not _UNSET:
        saved_extras = set_extra_values(
            session,
            entity_type=EntityType.COUNTERPARTY.value,
            entity_id=item.id,
            values=values.items(),
        )
    record_audit(
        session,
        action=AuditAction.CUSTOMER_UPDATE,
        entity_type="counterparty",
        entity_id=item.counterparty_no,
        actor=actor,
        before=before,
        after={
            "display_name": item.display_name,
            "status": item.status,
            **{name: getattr(item, name) for name in normalized_fields},
            **({"extra_values": saved_extras} if saved_extras else {}),
        },
    )
    return item


def set_counterparty_status(
    session: Session, counterparty_id: int, active: bool, *, actor: str
) -> Counterparty:
    """停用后不可参与新订单；有历史参与关系不物理删除（BAS-02-05）。"""
    active = required_bool(active, field="active")
    item = get_counterparty(session, counterparty_id, for_update=True)
    if item.status == CounterpartyStatus.MERGED.value:
        raise Validation("已合并的合作方不能变更状态")
    before = item.status
    item.status = (
        CounterpartyStatus.ACTIVE.value if active else CounterpartyStatus.DISABLED.value
    )
    item.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.CUSTOMER_UPDATE,
        entity_type="counterparty",
        entity_id=item.counterparty_no,
        actor=actor,
        before={"status": before},
        after={"status": item.status},
    )
    return item


def assert_counterparty_usable(session: Session, counterparty_id: int) -> Counterparty:
    item = get_counterparty(session, counterparty_id, for_share=True)
    if item.status == CounterpartyStatus.MERGED.value:
        raise Validation("合作方已合并，请选择目标档案", code=ErrorCode.COUNTERPARTY_DISABLED)
    if item.status != CounterpartyStatus.ACTIVE.value:
        raise Validation(
            f"合作方 {item.counterparty_no} 已拉黑，不可作为新订单参与方",
            code=ErrorCode.COUNTERPARTY_DISABLED,
            details={"counterparty_no": item.counterparty_no, "status": item.status},
        )
    types = session.scalar(select(OptionSet).where(OptionSet.code == "COUNTERPARTY_TYPE").execution_options(populate_existing=True))
    if types is not None and not any(option.get("value") == item.type and not option.get("disabled") for option in types.options or []):
        raise Validation("合作方类型已停用，请重新选择", details={"field": "type", "value": item.type})
    return item
