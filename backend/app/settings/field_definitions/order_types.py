"""业务类型主数据服务（资金账户由 pools.get_default_pool 统一解析）。"""
from __future__ import annotations
from typing import cast
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from app.core.input_validation import required_bool
from app.shared.audit import record_audit
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.shared.numbering import ensure_sequence
from app.domain.enums import AuditAction, OrderType
from app.domain.foundation import OrderTypeDef
from ._common import _NOT_PROVIDED, _get_order_type_or_404, _non_negative_int, _normalize_code, _required_name, _snapshot
# ------------------------------------------------------------------ 业务类型
def list_order_types(session: Session, *, include_inactive: bool = True) -> list[OrderTypeDef]:
    stmt = select(OrderTypeDef).order_by(OrderTypeDef.sort_order, OrderTypeDef.id)
    if not include_inactive:
        stmt = stmt.where(OrderTypeDef.is_active.is_(True))
    return list(session.scalars(stmt))
def reorder_order_types(session: Session, ids: list[int], expected_ids: list[int], *, actor: str) -> list[OrderTypeDef]:
    session.execute(select(func.pg_advisory_xact_lock(1212831575, 1)))
    rows = list(session.scalars(select(OrderTypeDef).order_by(OrderTypeDef.sort_order, OrderTypeDef.id).execution_options(populate_existing=True)))
    current = [row.id for row in rows]
    if current != expected_ids:
        raise Conflict("业务类型顺序已变更，请刷新后重试", code=ErrorCode.VERSION_CONFLICT)
    if len(ids) != len(current) or set(ids) != set(current):
        raise Validation("业务类型排序列表不完整")
    by_id = {row.id: row for row in rows}
    for index, item_id in enumerate(ids):
        by_id[item_id].sort_order = index
        by_id[item_id].updated_by = actor
    record_audit(session, action=AuditAction.ORDER_TYPE_UPDATE, entity_type="OrderTypeDef", entity_id="order",
                 actor=actor, before={"order": current}, after={"order": ids})
    session.flush()
    return [by_id[item_id] for item_id in ids]


def get_order_type_by_code(session: Session, code: str) -> OrderTypeDef | None:
    return session.scalar(select(OrderTypeDef).where(OrderTypeDef.code == _normalize_code(code)))
def require_order_type_by_code(session: Session, code: str) -> OrderTypeDef:
    order_type = get_order_type_by_code(session, code)
    if order_type is None:
        raise NotFound("业务类型不存在", details={"order_type_code": code})
    return order_type
def create_order_type(
    session: Session,
    *,
    code: str,
    name: str,
    actor: str,
    is_zero_principal: bool = False,
    sort_order: int = 0,
    description: str | None = None,
) -> OrderTypeDef:
    """初始化固定的业务类型，已有配置不会由种子覆盖。"""
    normalized = _normalize_code(code)
    if normalized == "DFQ":
        raise Validation("该业务类型已下线，不能重新创建", details={"code": normalized})
    if normalized not in OrderType.values():
        raise Validation("仅支持回收、提号和代挂", details={"code": normalized})
    normalized_name = _required_name(name, field="name")
    is_zero_principal = required_bool(is_zero_principal, field="is_zero_principal")
    sort_order = _non_negative_int(sort_order, field="sort_order")
    if session.scalar(select(OrderTypeDef).where(OrderTypeDef.code == normalized)) is not None:
        raise Validation(
            f"业务代码 {normalized} 已存在",
            code=ErrorCode.DUPLICATE_CODE,
            details={"code": normalized},
        )
    prefix = normalized
    if session.scalar(
        select(OrderTypeDef.id).where(OrderTypeDef.sequence_prefix == prefix)
    ) is not None:
        raise Validation(f"编号前缀 {prefix} 已存在", details={"sequence_prefix": prefix})
    sequence_key = f"ORDER_{normalized}"
    order_type = OrderTypeDef(
        code=normalized,
        name=normalized_name,
        is_zero_principal=is_zero_principal,
        sequence_prefix=prefix,
        sequence_key=sequence_key,
        is_active=True,
        sort_order=sort_order,
        description=description,
        created_by=actor,
        updated_by=actor,
    )
    session.add(order_type)
    session.flush()
    ensure_sequence(session, sequence_key, prefix, 4)
    record_audit(
        session,
        action=AuditAction.ORDER_TYPE_CREATE,
        entity_type="OrderTypeDef",
        entity_id=order_type.id,
        actor=actor,
        after=_snapshot(order_type, ("code", "name", "is_zero_principal", "sequence_prefix")),
    )
    return order_type
def update_order_type(
    session: Session,
    order_type_id: int,
    *,
    actor: str,
    name: str | None = None,
    description: str | None | object = _NOT_PROVIDED,
    sort_order: int | None = None,
    is_zero_principal: bool | None = None,
) -> OrderTypeDef:
    """BAS-02-03：code / 编号前缀一旦使用即不可改。"""
    session.execute(select(func.pg_advisory_xact_lock(1212831575, 1)))
    order_type = _get_order_type_or_404(session, order_type_id)
    if sort_order is not None:
        sort_order = _non_negative_int(sort_order, field="sort_order")
    before = _snapshot(order_type, ("name", "description", "sort_order", "is_zero_principal"))
    if name is not None:
        order_type.name = _required_name(name, field="name")
    if description is not _NOT_PROVIDED:
        order_type.description = cast(str | None, description)
    if sort_order is not None:
        order_type.sort_order = sort_order
    if is_zero_principal is not None:
        order_type.is_zero_principal = required_bool(
            is_zero_principal, field="is_zero_principal"
        )
    order_type.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_TYPE_UPDATE,
        entity_type="OrderTypeDef",
        entity_id=order_type.id,
        actor=actor,
        before=before,
        after=_snapshot(order_type, ("name", "description", "sort_order", "is_zero_principal")),
    )
    return order_type
def set_order_type_active(
    session: Session, order_type_id: int, is_active: bool, *, actor: str
) -> OrderTypeDef:
    """启用或停用业务类型。"""
    is_active = required_bool(is_active, field="is_active")
    order_type = _get_order_type_or_404(session, order_type_id)
    before = _snapshot(order_type, ("is_active",))
    order_type.is_active = is_active
    order_type.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_TYPE_DISABLE,
        entity_type="OrderTypeDef",
        entity_id=order_type.id,
        actor=actor,
        before=before,
        after=_snapshot(order_type, ("is_active",)),
    )
    return order_type
