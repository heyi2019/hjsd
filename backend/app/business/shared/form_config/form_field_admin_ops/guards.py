"""表单字段依赖护栏与系统术语字段锁定。"""
from __future__ import annotations
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import NotFound, Validation
from app.shared.forms.form_field_rules import reject_retired_form_config_access
from app.domain.trade_models.form_config import OrderFormField

# 系统统一术语字段：显示名由业务口径固定（如 payment_pool_id 全站统一「资金账户」），
# 配置中心只读展示；此集合是最终裁决，防止绕过界面直接调接口改名。
FIXED_LABEL_FIELD_KEYS = frozenset({"payment_pool_id"})


def _get_field(session: Session, definition_id: int, *, for_update: bool) -> OrderFormField:
    definition = session.get(OrderFormField, definition_id, with_for_update=for_update)
    if definition is None:
        raise NotFound(
            f"表单字段 {definition_id} 不存在", details={"order_form_field_id": definition_id}
        )
    reject_retired_form_config_access(definition.order_type_code, definition.field_key)
    return definition


def _dependent_field_labels(session: Session, definition: OrderFormField) -> list[str]:
    """返回把该字段作为条件依赖的其它字段标签（同作用域；条件只允许同作用域引用）。

    停用/删除被依赖的字段会让下游条件必填永久无法命中（依赖值恒空），
    表现为「设置页显示条件必填、表单却永不转必填」的静默失效，故两处均需拦截。
    """
    rows = session.scalars(
        select(OrderFormField).where(
            OrderFormField.order_type_code == definition.order_type_code,
            OrderFormField.id != definition.id,
            # 只统计仍生效的依赖者：已停用字段的条件必填本已失效，
            # 不应再反过来拦住被依赖字段的停用/删除（否则需先去「已停用」视图清依赖）。
            OrderFormField.is_active.is_(True),
        )
    )
    labels: list[str] = []
    for row in rows:
        condition = row.required_when or {}
        if definition.field_key in (condition.get("field"), (condition.get("second") or {}).get("field"),
                                    (row.input_rules or {}).get("copy_from")):
            labels.append(row.label)
    return sorted(labels)


def _assert_dependency_active(session: Session, definition: OrderFormField) -> None:
    """启用字段前校验其条件必填依赖仍生效，避免重新启用后依赖悬空而静默失效。

    字段停用期间，其依赖字段可能被停用/删除（此时停用/删除护栏已不再拦，因为
    本字段已失效）；重新启用前必须确认依赖字段仍 active，否则条件必填永不命中，
    表现为「设置页显示条件必填、表单却永不转必填」。
    """
    condition = definition.required_when or {}
    for item in (condition, condition.get("second") or {}):
        if item.get("field"):
            _check_source(session, definition, item["field"])
    source = (definition.input_rules or {}).get("copy_from")
    if source:
        _check_source(session, definition, source, copying=True)


def _check_source(session: Session, definition: OrderFormField, dep: str, *, copying: bool = False) -> None:
    if dep == definition.field_key:
        raise Validation("字段不能自动带入自身")
    dep_row = session.scalar(
        select(OrderFormField).where(
            OrderFormField.order_type_code == definition.order_type_code,
            OrderFormField.field_key == dep,
            OrderFormField.is_active.is_(True),
        )
    )
    if dep_row is not None and any((dep_row.required_when or {}).get(key) for key in ("hide_when_unmet", "readonly_when_unmet")):
        raise Validation("不能依赖可能被隐藏或只读的字段")
    if copying and dep_row is not None:
        if not dep_row.is_custom or dep_row.field_type != "TEXT":
            raise Validation("自动带入来源必须是自定义文本字段")
        seen = {definition.field_key}
        source = dep_row
        while source:
            if source.field_key in seen:
                raise Validation("自动带入不能循环引用")
            seen.add(source.field_key)
            key = (source.input_rules or {}).get("copy_from")
            if not key:
                break
            source = session.scalar(select(OrderFormField).where(
                OrderFormField.order_type_code == definition.order_type_code, OrderFormField.field_key == key,
            ))
    if dep_row is None:
        raise Validation(
            f"字段「{definition.label}」的条件必填依赖「{dep}」不存在或已停用，无法启用；"
            f"请先恢复依赖字段或解除条件必填",
            details={
                "field_key": definition.field_key,
                "order_type_code": definition.order_type_code,
                "dependency": dep,
            },
        )


def _reject_if_dependent(
    session: Session, definition: OrderFormField, *, action: str
) -> None:
    dependents = _dependent_field_labels(session, definition)
    if not dependents:
        return
    joined = "、".join(f"「{label}」" for label in dependents)
    raise Validation(
        f"字段「{definition.label}」被 {len(dependents)} 个条件必填引用（{joined}），"
        f"无法{action}；请先解除这些字段的条件必填",
        details={
            "field_key": definition.field_key,
            "order_type_code": definition.order_type_code,
            "dependents": dependents,
        },
    )
