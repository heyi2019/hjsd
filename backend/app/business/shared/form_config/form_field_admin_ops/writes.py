"""表单字段写入：新增、编辑、启停与删除。"""
from __future__ import annotations
from collections.abc import Sequence
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.shared.audit import record_audit
from app.shared.option_codes import allocate_option_code
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.domain.enums import AuditAction
from app.domain.form_scopes import FORM_SCOPES, GROUP_SYSTEM, REQUIRED_CORE_FIELDS
from app.domain.options import CUSTOM_DICTIONARY_REGISTRY, OptionSet, custom_dictionary_bindings
from app.domain.trade_models.form_config import OrderFormField
from app.shared.form_field_rules import (
    FIELD_TYPES, FIELD_KEY_PATTERN, ORDER_TYPE_CODE_PATTERN, _UNSET,
    _validate_section, _normalize_required_when, _normalize_field_options, reject_retired_form_config_access,
)
from .guards import FIXED_LABEL_FIELD_KEYS, _reject_if_dependent


def _allocate_field_options(session: Session, code: str, key: str, options: Sequence[Any] | None,
                            existing: Sequence[dict[str, str]] = ()) -> Sequence[Any] | None:
    if options is None:
        return None
    values = [item.get("value", "") for item in existing]
    result = []
    for raw in options:
        if not isinstance(raw, dict):
            result.append(raw)
            continue
        item = dict(raw)
        label = str(item.get("label", "")).strip()
        if not label:
            raise Validation("字段选项名称不能为空", details={"field": "options"})
        if not str(item.get("value", "")).strip():
            if label in {"有", "对", "是"}:
                item["value"] = "Y"
            elif label in {"无", "否", "不"}:
                item["value"] = "N"
            else:
                item["value"] = allocate_option_code(session, f"form:{code}:{key}", key, values)
        values.append(str(item["value"]))
        result.append(item)
    return result

def create_order_form_field(
    session: Session,
    *,
    order_type_code: str,
    field_key: str,
    label: str,
    actor: str,
    field_type: str = "TEXT",
    options: Sequence[str] | None = None,
    flow_direction: str | None = None,
    required: bool = False,
    required_when: Any = None,
    is_active: bool = True,
    sort_order: int = 0,
    section: str = "EXTRA",
    note: str | None = None,
) -> OrderFormField:
    """新增自定义表单字段；核心字段由种子锁定，不在 UI 暴露新增入口。"""
    code = (order_type_code or "").strip().upper()
    reject_retired_form_config_access(code)
    if any(scope.code == code and scope.group == GROUP_SYSTEM for scope in FORM_SCOPES):
        raise Validation("系统表单仅支持配置现有字段，不能新增自定义字段")
    if not ORDER_TYPE_CODE_PATTERN.match(code):
        raise Validation(
            "表单作用域 code 必须为 2-16 位大写字母或数字",
            details={"field": "order_type_code", "value": order_type_code},
        )
    if not isinstance(field_type, str) or field_type not in FIELD_TYPES:
        raise Validation(
            f"字段类型必须为 {FIELD_TYPES}", details={"field": "field_type", "value": field_type}
        )
    if isinstance(sort_order, bool) or not isinstance(sort_order, int) or sort_order < 0:
        raise Validation("排序值必须为非负整数", details={"field": "sort_order"})
    if flow_direction is not None and flow_direction not in {"BASE", "IN", "OUT"}:
        raise Validation("资金流向性质不合法", details={"field": "flow_direction"})
    key = (field_key or "").strip()
    if not FIELD_KEY_PATTERN.match(key):
        raise Validation(
            "字段键必须为小写字母开头，仅含小写字母、数字与下划线",
            details={"field": "field_key", "value": field_key},
        )
    if key in REQUIRED_CORE_FIELDS.get(code, ()):
        raise Validation("系统必填字段由系统维护，不能重复创建", details={"field_key": key})
    if not isinstance(label, str) or not label.strip():
        raise Validation("字段名称不能为空", details={"field": "label"})
    _validate_section(section)
    normalized_options = _normalize_field_options(field_type, _allocate_field_options(session, code, key, options))
    exists = session.scalar(
        select(OrderFormField).where(
            OrderFormField.order_type_code == code, OrderFormField.field_key == key
        )
    )
    if exists is not None:
        raise Conflict(
            f"字段 {key} 已存在",
            code=ErrorCode.DUPLICATE_CODE,
            details={"order_type_code": code, "field_key": key},
        )
    if not isinstance(required, bool):
        raise Validation("required 必须为布尔值", details={"field": "required"})
    # 必填与条件必填互斥：required=True 时忽略条件配置。
    normalized_condition = (
        None
        if required
        else _normalize_required_when(
            session, order_type_code=code, field_key=key, required_when=required_when
        )
    )
    definition = OrderFormField(
        order_type_code=code,
        field_key=key,
        label=label.strip(),
        field_type=field_type,
        options=normalized_options or None,
        flow_direction=flow_direction,
        required=required,
        required_when=normalized_condition,
        is_active=is_active,
        sort_order=sort_order,
        locked=False,
        is_custom=True,
        section=section,
        note=note,
        created_by=actor,
        updated_by=actor,
    )
    session.add(definition)
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_FORM_FIELD_CHANGE,
        entity_type="order_form_field",
        entity_id=f"{code}.{key}",
        actor=actor,
        after={
            "label": definition.label,
            "is_active": definition.is_active,
            "required_when": definition.required_when,
        },
    )
    return definition


def update_order_form_field(
    session: Session,
    definition_id: int,
    *,
    actor: str,
    label: str | None = None,
    field_type: str | None = None,
    options: Sequence[str] | None | object = None,
    expected_options: Sequence[dict] | None | object = _UNSET,
    required: bool | None = None,
    required_when: Any = _UNSET,
    sort_order: int | None = None,
    section: str | None = None,
    note: str | None | object = _UNSET,
    flow_direction: str | None | object = _UNSET,
) -> OrderFormField:
    """编辑字段：label/类型/选项/必填态/排序/备注可改；field_key 与 code 固定。"""
    definition = session.get(OrderFormField, definition_id, with_for_update=True)
    if definition is None:
        raise NotFound(
            f"表单字段 {definition_id} 不存在", details={"order_form_field_id": definition_id}
        )
    reject_retired_form_config_access(definition.order_type_code)
    if expected_options is not _UNSET and list(expected_options or []) != list(definition.options or []):
        raise Conflict("字段选项已更改，请重新加载后再试", code=ErrorCode.VERSION_CONFLICT)
    if definition.field_key in REQUIRED_CORE_FIELDS.get(definition.order_type_code, ()):
        if required is False or (required_when is not _UNSET and required_when is not None):
            raise Validation("该业务必填字段不可改为选填或条件必填")
    if definition.locked and any(scope.code == definition.order_type_code and scope.group == GROUP_SYSTEM for scope in FORM_SCOPES):
        if required is False or (required_when is not _UNSET and required_when is not None):
            raise Validation("系统必填字段不可改为选填或条件必填")
    if label is not None:
        if not isinstance(label, str) or not label.strip():
            raise Validation("字段名称不能为空", details={"field": "label"})
        next_label = label.strip()
    else:
        next_label = definition.label
    # 系统统一术语字段禁止改名：同值回传（前端整表提交）放行，任何实际改名一律 422。
    if definition.field_key in FIXED_LABEL_FIELD_KEYS and next_label != definition.label:
        raise Validation(
            "该字段为系统统一术语，字段名称不可修改",
            details={
                "field": "label",
                "field_key": definition.field_key,
                "current": definition.label,
            },
        )
    # 类型创建后固定：值结构（单值/多值、标量类型）由类型决定，改类型会让
    # 历史 form_extra 值（字符串 vs 数组、类型语义）渲染异常，故禁止变更。
    # 前端编辑弹窗的类型选择器本就 disabled（仅新增时可定类型），此处为最终裁决。
    next_type = definition.field_type
    if field_type is not None:
        if not isinstance(field_type, str) or field_type not in FIELD_TYPES:
            raise Validation(
                f"字段类型必须为 {FIELD_TYPES}", details={"field": "field_type", "value": field_type}
            )
        if field_type != definition.field_type:
            raise Validation(
                "字段类型创建后不可变更（如需变更请新增字段并迁移历史值）",
                details={"field": "field_type", "value": field_type, "current": definition.field_type},
            )
    next_options = list(definition.options or [])
    if options is not None:
        raw_options = list(options)
        if raw_options:
            if definition.is_custom:
                previous_values = {item.get("value") for item in next_options if isinstance(item, dict)}
                if any(isinstance(item, dict) and item.get("value") and item["value"] not in previous_values
                       for item in raw_options):
                    raise Validation("字段选项编码不可修改，新增选项只需填写名称", details={"field": "options"})
            next_options = _normalize_field_options(next_type, _allocate_field_options(session, definition.order_type_code, definition.field_key, raw_options, next_options))
        elif not next_options:
            # 动态字典字段（game_type/customer_id/pool_id 等）库内 options 为空，
            # 前端编辑改名时会把空选项数组一并回传 → 按「未变更」处理，
            # 避免单纯改名被「选择型字段至少需要一个选项」误拦（新增路径仍强制非空）。
            pass
        else:
            raise Validation("选择型字段至少需要一个选项", details={"field": "options"})
    before = {
        "label": definition.label,
        "field_type": definition.field_type,
        "options": definition.options,
        "required": definition.required,
        "required_when": definition.required_when,
        "sort_order": definition.sort_order,
        "note": definition.note,
    }
    definition.label = next_label
    if section is not None:
        _validate_section(section)
        definition.section = section
    definition.field_type = next_type
    definition.options = next_options or None
    if required is not None:
        if not isinstance(required, bool):
            raise Validation("required 必须为布尔值", details={"field": "required"})
        definition.required = required
        if required:
            # 必填与条件必填互斥：设为必填即清除条件。
            definition.required_when = None
    if required_when is not _UNSET:
        if required_when is not None and definition.required:
            raise Validation(
                "字段已设为必填，不能再配置条件必填（请先设为选填）",
                details={"field": "required_when"},
            )
        definition.required_when = (
            None
            if required_when is None
            else _normalize_required_when(
                session,
                order_type_code=definition.order_type_code,
                field_key=definition.field_key,
                required_when=required_when,
            )
        )
    if sort_order is not None:
        if isinstance(sort_order, bool) or not isinstance(sort_order, int) or sort_order < 0:
            raise Validation("排序值必须为非负整数", details={"field": "sort_order"})
        definition.sort_order = sort_order
    if note is not _UNSET:
        definition.note = note
    if flow_direction is not _UNSET:
        if flow_direction is not None and flow_direction not in {"BASE", "IN", "OUT"}:
            raise Validation("资金流向性质不合法", details={"field": "flow_direction"})
        definition.flow_direction = flow_direction
    definition.updated_by = actor
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_FORM_FIELD_CHANGE,
        entity_type="order_form_field",
        entity_id=f"{definition.order_type_code}.{definition.field_key}",
        actor=actor,
        before=before,
        after={
            "label": definition.label,
            "field_type": definition.field_type,
            "options": definition.options,
            "required": definition.required,
            "required_when": definition.required_when,
            "sort_order": definition.sort_order,
            "note": definition.note,
        },
    )
    return definition


def set_order_form_field_active(
    session: Session, definition_id: int, active: bool, *, actor: str
) -> OrderFormField:
    """停用/启用字段：核心字段(locked)也允许切换 is_active，由前端提示风险。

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
    if definition.locked:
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
        before={"label": definition.label, "is_active": definition.is_active},
        after={"deleted": True},
    )
    session.delete(definition)
    session.flush()
