"""表单字段的新增与编辑。"""
from __future__ import annotations
from collections.abc import Sequence
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.shared.audit import record_audit
from app.shared.options.option_codes import allocate_option_code
from app.core.errors import Conflict, ErrorCode, NotFound, Validation
from app.domain.enums import AuditAction
from app.domain.form_scopes import FORM_SCOPES, GROUP_SYSTEM, REQUIRED_CORE_FIELDS
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_rules import (
    FIELD_TYPES, FIELD_KEY_PATTERN, ORDER_TYPE_CODE_PATTERN, _UNSET,
    _validate_section, _normalize_required_when, _normalize_field_options, reject_retired_form_config_access,
)
from .guards import FIXED_LABEL_FIELD_KEYS, _reject_if_dependent, _check_source
from .audit import field_audit_snapshot


def _input_rules(scope: str, custom: bool, kind: str, rules: dict | None) -> dict | None:
    if not rules:
        return None
    if scope not in {"HS", "TH", "DG"} or not custom:
        raise Validation("输入规则仅适用于建单自定义字段")
    if kind != "TEXT" and (rules.get("max_length") is not None or rules.get("copy_from")):
        raise Validation("仅文本字段可以设置字数限制和自动带入")
    low, high = rules.get("minimum"), rules.get("maximum")
    if kind != "NUMBER" and (low is not None or high is not None):
        raise Validation("仅数字字段可以设置上下限")
    if low is not None and high is not None and low > high:
        raise Validation("最小值不能大于最大值")
    return rules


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
    override_allowed: bool = True,
    input_rules: dict | None = None,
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
    if code == "LEAD" and key in {"followup_user_id", "next_followup_date"}:
        raise Validation("该字段键已用于系统跟进字段，请更换字段键", details={"field_key": key})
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
    proof = code in {"HS", "TH", "DG", "SALEREC", "SALETH", "SALEDG"} and key == "business_proof_images"
    sale_link = code in {"SALEREC", "SALETH", "SALEDG"} and key == "sale_customer_link"
    binding = code == "INSTDELIVER" and key in {"bound_phone", "bound_phone_owner"}
    payment_proof = code in {"HS", "TH", "REFUND", "STUDIOEXP", "SALEREC", "SALETH", "SALEDG"} and key == "proof_images"
    preset = proof or payment_proof or sale_link or binding
    if preset and (field_type != "TEXT" or input_rules or normalized_condition):
        raise Validation("请通过表单的专用入口添加预置字段")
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
        is_custom=not preset,
        section=section,
        override_allowed=override_allowed,
        input_rules=_input_rules(code, True, field_type, input_rules),
        note=note,
        created_by=actor,
        updated_by=actor,
    )
    if source := (definition.input_rules or {}).get("copy_from"):
        _check_source(session, definition, source, copying=True)
    session.add(definition)
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_FORM_FIELD_CHANGE,
        entity_type="order_form_field",
        entity_id=f"{code}.{key}",
        actor=actor,
        after=field_audit_snapshot(definition),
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
    override_allowed: bool | None | object = _UNSET,
    input_rules: Any = _UNSET,
    note: str | None | object = _UNSET,
    flow_direction: str | None | object = _UNSET,
) -> OrderFormField:
    """编辑字段：label/类型/选项/必填态/排序/备注可改；field_key 与 code 固定。"""
    definition = session.get(OrderFormField, definition_id, with_for_update=True)
    if definition is None:
        raise NotFound(
            f"表单字段 {definition_id} 不存在", details={"order_form_field_id": definition_id}
        )
    reject_retired_form_config_access(definition.order_type_code, definition.field_key)
    if expected_options is not _UNSET and list(expected_options or []) != list(definition.options or []):
        raise Conflict("字段选项已更改，请重新加载后再试", code=ErrorCode.VERSION_CONFLICT)
    if definition.field_key in REQUIRED_CORE_FIELDS.get(definition.order_type_code, ()):
        if required is False or (required_when is not _UNSET and required_when is not None):
            raise Validation("该业务必填字段不可改为选填或条件必填")
    if definition.locked and (definition.order_type_code, definition.field_key) != ("SYSREMIND", "inventoryAgingDays") and any(scope.code == definition.order_type_code and scope.group == GROUP_SYSTEM for scope in FORM_SCOPES):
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
        if not definition.is_custom and (definition.order_type_code, definition.field_key) in {
            ("TH", "supplier_source"), ("INSTFOLLOW", "result"),
        }:
            raise Validation("该字段选项由业务提供，不可手工维护", details={"field": "options"})
        raw_options = list(options)
        if raw_options:
            if definition.is_custom:
                previous_values = {item.get("value") for item in next_options if isinstance(item, dict)}
                if any(isinstance(item, dict) and item.get("value") and item["value"] not in previous_values
                       for item in raw_options):
                    raise Validation("字段选项编码不可修改，新增选项只需填写名称", details={"field": "options"})
            next_options = _normalize_field_options(next_type, _allocate_field_options(session, definition.order_type_code, definition.field_key, raw_options, next_options))
        else:
            next_options = _normalize_field_options(next_type, raw_options)
    before = field_audit_snapshot(definition)
    if definition.order_type_code in {"HS", "TH"} and definition.field_key == "payment_pool_id":
        # 旧配置读取时已按业务必填展示，下一次保存时一并校正存量值。
        definition.required = definition.is_active = definition.locked = True
        definition.required_when = None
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
        if required_when and not definition.is_custom and definition.field_key in {"proof_images"}:
            raise Validation("支付凭证仅支持必填或选填")
        if isinstance(required_when, dict) and required_when.get("second") and not definition.is_custom:
            raise Validation("组合条件仅适用于建单自定义字段")
        if isinstance(required_when, dict) and (required_when.get("hide_when_unmet") or required_when.get("readonly_when_unmet")):
            if not definition.is_custom:
                raise Validation("条件隐藏和只读仅适用于建单自定义字段")
            _reject_if_dependent(session, definition, action="设置条件隐藏或只读")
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
    if input_rules is not _UNSET:
        definition.input_rules = _input_rules(definition.order_type_code, definition.is_custom, next_type, input_rules)
        if source := (definition.input_rules or {}).get("copy_from"):
            _check_source(session, definition, source, copying=True)
    if note is not _UNSET:
        definition.note = note
    if override_allowed is not _UNSET:
        if not isinstance(override_allowed, bool):
            raise Validation("override_allowed 必须为布尔值", details={"field": "override_allowed"})
        definition.override_allowed = override_allowed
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
        after=field_audit_snapshot(definition),
    )
    return definition
