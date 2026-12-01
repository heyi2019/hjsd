"""customers.counterparties：合作方档案与合作方参与方校验。

规则来源：BAS-02-05。停用后不可参与新订单，历史参与关系不物理删除。
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

from sqlalchemy import Select, func, or_, select
from sqlalchemy.orm import Session

from app.core.input_validation import required_bool, required_text
from app.shared.audit import record_audit
from app.core.errors import ErrorCode, NotFound, Validation
from app.core.like_pattern import like_contains
from app.shared.numbering import allocate_number
from app.domain.enums import (
    AuditAction,
    CounterpartyStatus,
    CounterpartyType,
    EntityType,
    SequenceKey,
)
from app.domain.parties import Counterparty

from ._common import _UNSET, _normalize_extra_values, apply_created_range
from app.shared.user_identity import actor_names
from app.shared.form_values import _validate_required_extras, set_extra_values

# --------------------------------------------------------------------- 合作方
def _keyword_filter(stmt: Select[Any], keyword: str | None) -> Select[Any]:
    if not keyword:
        return stmt
    pattern, escape = like_contains(keyword)
    return stmt.where(or_(*(
        column.ilike(pattern, escape=escape)
        for column in (Counterparty.counterparty_no, Counterparty.display_name, Counterparty.contact_name,
                       Counterparty.phone, Counterparty.wechat, Counterparty.qq)
    )))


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
    try:
        CounterpartyType(type)
    except ValueError as exc:
        raise Validation(
            f"合作方类型必须为 {CounterpartyType.values()}",
            details={"field": "type", "value": type},
        ) from exc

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


def _filter_counterparties(
    session: Session, stmt: Select[Any], *, type: str | None, status: str | None,
    created_by: Sequence[str] | None, keyword: str | None,
    created_from: date | None, created_to: date | None,
) -> Select[Any]:
    stmt = _keyword_filter(apply_created_range(stmt, Counterparty.created_at, created_from, created_to), keyword)
    if type:
        stmt = stmt.where(Counterparty.type == type)
    if status:
        stmt = stmt.where(Counterparty.status == status)
    if created_by:
        stmt = stmt.where(Counterparty.created_by.in_(actor_names(session, created_by)))
    return stmt


def list_counterparties(
    session: Session,
    *,
    type: str | None = None,
    status: str | None = None,
    created_by: Sequence[str] | None = None,
    keyword: str | None = None,
    limit: int,
    offset: int = 0,
    sort_desc: bool = False,
    created_from: date | None = None,
    created_to: date | None = None,
) -> list[Counterparty]:
    stmt = _filter_counterparties(session, select(Counterparty), type=type, status=status,
                                  created_by=created_by, keyword=keyword,
                                  created_from=created_from, created_to=created_to)
    stmt = stmt.limit(limit).offset(offset)
    return list(session.scalars(stmt.order_by(Counterparty.created_at.desc() if sort_desc else Counterparty.created_at.asc(), Counterparty.id.desc() if sort_desc else Counterparty.id.asc())).all())


def list_counterparty_options(session: Session, *, type: str, keyword: str = "", exact: bool = False):
    name = keyword.strip()
    stmt = select(Counterparty.id, Counterparty.counterparty_no, Counterparty.display_name).where(
        Counterparty.type == type, Counterparty.status == CounterpartyStatus.ACTIVE.value,
    )
    if exact:
        stmt = stmt.where(Counterparty.display_name == name)
    elif name:
        pattern, escape = like_contains(name)
        stmt = stmt.where(or_(Counterparty.counterparty_no.ilike(pattern, escape=escape),
                              Counterparty.display_name.ilike(pattern, escape=escape)))
    return session.execute(stmt.order_by(Counterparty.created_at, Counterparty.id).limit(1 if exact else 20)).all()


def count_counterparties(
    session: Session, *, type: str | None = None, status: str | None = None,
    created_by: Sequence[str] | None = None,
    keyword: str | None = None,
    created_from: date | None = None, created_to: date | None = None,
) -> int:
    stmt = _filter_counterparties(session, select(func.count(Counterparty.id)), type=type, status=status,
                                  created_by=created_by, keyword=keyword,
                                  created_from=created_from, created_to=created_to)
    return int(session.scalar(stmt) or 0)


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
    allowed_fields = {
        "display_name", "contact_name", "phone", "wechat", "qq", "source", "note",
    }
    for name in fields:
        if name not in allowed_fields:
            raise Validation("合作方更新字段不受支持", details={"field": name})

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


def assert_counterparty_usable(
    session: Session, counterparty_id: int, *, expected_type: str | None = None
) -> Counterparty:
    item = get_counterparty(session, counterparty_id, for_share=True)
    if item.status != CounterpartyStatus.ACTIVE.value:
        raise Validation(
            f"合作方 {item.counterparty_no} 已停用，不可作为新订单参与方",
            code=ErrorCode.COUNTERPARTY_DISABLED,
            details={"counterparty_no": item.counterparty_no, "status": item.status},
        )
    if expected_type and item.type != expected_type:
        raise Validation(
            f"合作方类型应为 {expected_type}，实际为 {item.type}",
            code=ErrorCode.PARTICIPANT_ROLE_INVALID,
            details={"counterparty_no": item.counterparty_no, "type": item.type},
        )
    return item
