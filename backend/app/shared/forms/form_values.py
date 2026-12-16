"""客户、需求、合作方与账号的扩展字段校验和写入。

扩展字段**不单独建表**：
- 定义：由设置页维护在 ``order_form_fields`` 中，按实体对应的表单作用域读取启用的自定义字段；
- 值：存放在对应实体的 ``form_extra``（JSON 列），各实体独立保存。

字段值不单独建表，删除字段定义不会连带删除 ``form_extra`` 里的历史值。
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound, Validation
from app.domain.enums import OrderType
from app.domain.parties import Counterparty, Customer, CustomerLead
from app.domain.trade_models.account import Account
from app.domain.trade_models.form_config import OrderFormField
from app.shared.forms.form_field_value import field_is_required, has_field_value, validate_field_value, validate_field_value_for_edit

# 每种实体的模型、字段作用域和展示名称在同一处维护。
_EXTRA_ENTITIES: dict[str, tuple[type, tuple[str, ...], str]] = {
    "customer": (Customer, ("CUSTOMER",), "客户"),
    "lead": (CustomerLead, ("LEAD", "LEADCLOSE", "LEADCONVERT"), "需求"),
    "counterparty": (Counterparty, ("COUNTERPARTY",), "合作方"),
    "account": (Account, OrderType.values(), "账号"),
}


def _extra_definitions(
    session: Session, entity_type: str, *, scope: str | None = None
) -> list[OrderFormField]:
    """按实体取设置页对应作用域的自定义字段定义。"""
    entity_config = _EXTRA_ENTITIES.get(entity_type)
    if entity_config is None:
        raise Validation("该实体未启用扩展字段", details={"entity_type": entity_type})
    _, scopes, _ = entity_config
    if scope is not None:
        if scope not in scopes:
            raise Validation("字段作用域与实体不匹配", details={"entity_type": entity_type, "scope": scope})
        scopes = (scope,)
    stmt = select(OrderFormField).where(
        OrderFormField.order_type_code.in_(scopes),
        OrderFormField.is_custom.is_(True),
        OrderFormField.is_active.is_(True),
    )
    if entity_type == "account":
        stmt = stmt.where(OrderFormField.section == "ACCOUNT_PRODUCT")
    return list(
        session.scalars(stmt.order_by(OrderFormField.sort_order, OrderFormField.id))
    )


def _validate_required_extras(
    session: Session, entity_type: str, values: Mapping[str, Any], *, partial: bool = False,
    scope: str | None = None, context: Mapping[str, Any] | None = None,
    changed_fields: Iterable[str] = (),
    definitions: Sequence[OrderFormField] | None = None,
) -> None:
    """必填扩展字段缺失即拒绝（BAS-04-04）。

    partial=True（更新路径）：只校验**本次提交**涉及到的必填字段非空，
    不要求把历史上已填过的必填字段再交一遍。
    """
    if definitions is None:
        definitions = _extra_definitions(session, entity_type, scope=scope)
    current_values = {**(context or {}), **values}
    changed = set(changed_fields) | set(values)
    missing = [
        definition.field_key
        for definition in definitions
        if (not partial or definition.field_key in values
            or (definition.required_when and definition.required_when.get("field") in changed))
        # 账号字段的条件依赖可能属于订单其他板块，已在建单时按完整表单校验。
        and (definition.required if entity_type == "account" else field_is_required(definition, current_values))
        and not has_field_value(current_values.get(definition.field_key))
    ]
    if missing:
        raise Validation(
            f"必填扩展字段未填写：{', '.join(missing)}",
            details={"fields": missing},
        )


def _validate_extra_values(
    session: Session,
    *,
    entity_type: str,
    entity_id: int | None,
    values: Iterable[tuple[str, Any]],
    scope: str | None = None,
    definitions: Sequence[OrderFormField] | None = None,
) -> dict[str, Any]:
    """按启用定义校验扩展值，返回归一化后的键值对。"""
    if definitions is None:
        definitions = _extra_definitions(session, entity_type, scope=scope)
    definitions_by_key = {
        definition.field_key: definition
        for definition in definitions
    }
    entity_config = _EXTRA_ENTITIES.get(entity_type)
    entity = session.get(entity_config[0], entity_id) if entity_id is not None and entity_config else None
    existing = (entity.form_extra or {}) if entity is not None else {}
    validated: dict[str, Any] = {}
    for field_key, value in values:
        definition = definitions_by_key.get(field_key)
        if definition is None:
            raise Validation(
                f"字段 {field_key} 未启用或不存在",
                details={"entity_type": entity_type, "entity_id": entity_id, "field_key": field_key},
            )
        if field_key in existing:
            validated[field_key] = validate_field_value_for_edit(definition, value, existing[field_key], strict=True)
        else:
            validated[field_key] = validate_field_value(definition, value, strict=True)
    return validated


def set_extra_values(
    session: Session,
    *,
    entity_type: str,
    entity_id: int,
    values: Iterable[tuple[str, Any]],
    require_all: bool = False,
    scope: str | None = None,
    context: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """按启用的字段定义写入扩展值；未启用字段拒绝写入（BAS-04-04）。"""
    if isinstance(entity_id, bool) or not isinstance(entity_id, int) or entity_id <= 0:
        raise Validation(
            "实体 ID 必须为正整数",
            details={"field": "entity_id", "entity_type": entity_type, "entity_id": entity_id},
        )
    values = list(values)
    entity_config = _EXTRA_ENTITIES.get(entity_type)
    if entity_config is None:
        raise Validation("该实体未启用扩展字段", details={"entity_type": entity_type})
    model, _, label = entity_config
    entity = session.get(model, entity_id)
    if entity is None:
        raise NotFound(f"{label} {entity_id} 不存在", details={"entity_type": entity_type, "entity_id": entity_id})
    values_map = {field_key: value for field_key, value in values}
    if len(values_map) != len(values):
        raise Validation("扩展字段不能重复提交", details={"field": "extra_values"})
    definitions = _extra_definitions(session, entity_type, scope=scope)
    if require_all:
        _validate_required_extras(session, entity_type, values_map, partial=False, scope=scope, context=context, definitions=definitions)
    saved = _validate_extra_values(
        session, entity_type=entity_type, entity_id=entity_id, values=values, scope=scope, definitions=definitions
    )
    merged = dict(entity.form_extra or {})
    for field_key, value in saved.items():
        if value is None or value == "" or value == []:
            merged.pop(field_key, None)
        else:
            merged[field_key] = value
    entity.form_extra = merged
    session.flush()
    return saved


__all__ = [
    "set_extra_values",
]
