"""表单字段的启停与删除及其依赖保护。"""
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.domain.enums import AuditAction
from app.domain.form_scopes import FORM_SCOPES, GROUP_SYSTEM, REQUIRED_CORE_FIELDS
from app.domain.options import CUSTOM_DICTIONARY_REGISTRY, OptionSet, custom_dictionary_bindings
from app.domain.trade_models.form_config import OrderFormField
from app.shared.audit import record_audit
from app.shared.form_field_rules import reject_retired_form_config_access
from .guards import _reject_if_dependent
from .audit import field_audit_snapshot


def set_order_form_field_active(
    session: Session, definition_id: int, active: bool, *, actor: str
) -> OrderFormField:
    """停用/启用字段：核心字段和业务必填字段不可停用。

    停用前校验依赖：被其它字段的条件必填引用时拒绝，避免条件静默失效。
    """
    if not isinstance(active, bool):
        raise Validation("active 必须为布尔值", details={"field": "active"})
    definition = session.get(OrderFormField, definition_id)
    if definition is None:
        raise NotFound(
            f"表单字段 {definition_id} 不存在", details={"order_form_field_id": definition_id}
        )
    reject_retired_form_config_access(definition.order_type_code)
    if not active and definition.field_key in REQUIRED_CORE_FIELDS.get(definition.order_type_code, ()):
        raise Validation(f"业务必填字段「{definition.label}」不可停用", details={"field_key": definition.field_key})
    # 核心字段(locked)走前端硬编码 Section 渲染，不读 is_active；
    # 若允许停用则界面仍渲染可填、与「停用=不出现」语义矛盾，故禁止停用。
    if not active and definition.locked:
        raise Validation(
            f"核心字段「{definition.label}」已锁定，不可停用",
            details={"field_key": definition.field_key},
        )
    if not active and definition.is_active:
        _reject_if_dependent(session, definition, action="停用")
    before = definition.is_active
    definition.is_active = active
    definition.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_FORM_FIELD_CHANGE,
        entity_type="order_form_field",
        entity_id=f"{definition.order_type_code}.{definition.field_key}",
        actor=actor,
        before={"is_active": before},
        after={"is_active": active},
    )
    return definition


def delete_order_form_field(session: Session, definition_id: int, *, actor: str) -> None:
    """删除字段：locked 核心字段禁止删除；自定义字段可删（历史值留存在 Order.form_extra）。"""
    definition = session.get(OrderFormField, definition_id, with_for_update=True)
    if definition is None:
        raise NotFound(
            f"表单字段 {definition_id} 不存在", details={"order_form_field_id": definition_id}
        )
    reject_retired_form_config_access(definition.order_type_code)
    if any(scope.code == definition.order_type_code and scope.group == GROUP_SYSTEM for scope in FORM_SCOPES):
        raise Validation("系统表单内置字段不可删除")
    if definition.locked or definition.field_key in REQUIRED_CORE_FIELDS.get(definition.order_type_code, ()):
        raise Validation(
            f"核心字段 {definition.label} 已锁定，不可删除（仅可改必填/停用）",
            details={"field_key": definition.field_key},
        )
    registry = session.scalar(select(OptionSet).where(OptionSet.code == CUSTOM_DICTIONARY_REGISTRY).with_for_update())
    try:
        bindings = custom_dictionary_bindings(registry.options if registry is not None else None)
    except ValueError as exc:
        raise Validation(str(exc)) from exc
    if any(field_id == definition_id for field_id, _label in bindings):
        raise Validation("该扩展字段已关联自定义字典，请先删除字典配置")
    _reject_if_dependent(session, definition, action="删除")
    record_audit(
        session,
        action=AuditAction.ORDER_FORM_FIELD_CHANGE,
        entity_type="order_form_field",
        entity_id=f"{definition.order_type_code}.{definition.field_key}",
        actor=actor,
        before=field_audit_snapshot(definition),
        after={"deleted": True},
    )
    session.delete(definition)
    session.flush()
