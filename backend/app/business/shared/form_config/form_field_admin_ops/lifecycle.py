"""表单字段的启停与删除及其依赖保护。"""
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.domain.enums import AuditAction
from app.domain.form_scopes import FORM_SCOPES, GROUP_SYSTEM, REQUIRED_CORE_FIELDS
from app.domain.trade_models.form_config import OrderFormField
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import reject_retired_form_config_access
from .guards import _reject_if_dependent, _assert_dependency_active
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
    reject_retired_form_config_access(definition.order_type_code, definition.field_key)
    if not active and definition.field_key in REQUIRED_CORE_FIELDS.get(definition.order_type_code, ()):
        raise Validation(f"业务必填字段「{definition.label}」不可停用", details={"field_key": definition.field_key})
    # 核心字段(locked)走前端硬编码 Section 渲染，不读 is_active；
    # 若允许停用则界面仍渲染可填、与「停用=不出现」语义矛盾，故禁止停用。
    configurable_field = (definition.order_type_code in {"HS", "TH", "DG"} and definition.field_key in {"game_account", "game_password", "game_type", "channel_region", "business_responsible_ids"}) or (definition.order_type_code == "HS" and definition.field_key == "bound_phone_owner") or (definition.order_type_code == "TH" and definition.field_key == "supplier_nickname") or (definition.order_type_code in {"HS", "DG"} and definition.field_key == "customer_id") or (definition.order_type_code, definition.field_key) in {("HS", "customer_source"), ("DG", "dg_customer_source"), ("TH", "supplier_source")} or (definition.order_type_code in {"INSTDEFAULT", "INSTWAIVE", "INSTEXTEND", "INSTCANCEL"} and definition.field_key == "reason") or (definition.order_type_code, definition.field_key) in {("LEADCLOSE", "reason"), ("LEADCONVERT", "order_id"), ("LEAD", "customer_id"), ("LEAD", "request_type"), ("LEAD", "target")}
    # 凭证由各录入页读取配置，锁定只保护字段不被删除。
    if not definition.is_custom and definition.field_key in {"proof_images", "expense_proof_images", "business_proof_images"}:
        configurable_field = True
    if not active and definition.locked and not configurable_field and (definition.order_type_code, definition.field_key) != ("SYSREMIND", "inventoryAgingDays"):
        raise Validation(
            f"核心字段「{definition.label}」已锁定，不可停用",
            details={"field_key": definition.field_key},
        )
    if not active and definition.is_active:
        _reject_if_dependent(session, definition, action="停用")
    # 重新启用时校验条件必填依赖仍生效：字段停用期间其依赖字段可能已被停用/删除，
    # 此时直接启用会留下悬空依赖（条件永不命中），故启用前先确认。
    if active and not definition.is_active and (definition.required_when or definition.input_rules):
        _assert_dependency_active(session, definition)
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
    reject_retired_form_config_access(definition.order_type_code, definition.field_key)
    if any(scope.code == definition.order_type_code and scope.group == GROUP_SYSTEM for scope in FORM_SCOPES):
        raise Validation("系统表单内置字段不可删除")
    if definition.locked or definition.field_key in REQUIRED_CORE_FIELDS.get(definition.order_type_code, ()):
        raise Validation(
            f"核心字段 {definition.label} 已锁定，不可删除（仅可改必填/停用）",
            details={"field_key": definition.field_key},
        )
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
