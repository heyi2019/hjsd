"""business.shared.form_config.section_labels：建单表单板块标题的读写（含核心板块锁定）。"""
from __future__ import annotations

from collections.abc import Mapping

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.shared.audit import record_audit
from app.core.errors import Validation
from app.domain.enums import AuditAction
from app.domain.trade_models.form_config import OrderFormField, OrderFormSectionLabel

from app.shared.forms.form_field_rules import (
    FIELD_SECTIONS,
    ORDER_TYPE_CODE_PATTERN,
    _validate_section,
    reject_retired_form_config_access,
)
from app.domain.form_scopes import SCOPE_CODES
from .device_layouts import LAYOUT_KEYS, rename_layout_section


def _section_scope(order_type_code: str) -> str:
    code = (order_type_code or "").strip().upper()
    reject_retired_form_config_access(code)
    if not ORDER_TYPE_CODE_PATTERN.match(code):
        raise Validation(
            "表单作用域 code 必须为 2-16 位大写字母或数字",
            details={"field": "order_type_code", "value": order_type_code},
        )
    return code


def _sections(*codes: str):
    return select(OrderFormSectionLabel).where(
        OrderFormSectionLabel.order_type_code.in_(codes),
        OrderFormSectionLabel.section_key.not_in(LAYOUT_KEYS.values()),
    ).execution_options(populate_existing=True)


def get_section_labels_by_scope(session: Session, scopes: list[str]) -> dict[str, dict[str, str]]:
    result: dict[str, dict[str, str]] = {_section_scope(code): {} for code in scopes}
    for row in session.scalars(_sections(*result)):
        result[row.order_type_code][row.section_key] = row.label
    return result


def get_section_labels(session: Session, *, order_type_code: str) -> dict[str, str]:
    """返回该业务类型下已自定义（落库）的板块标题映射：section_key -> 显示标题。

    仅返回被显式覆盖的板块；前端在无配置值时用硬编码 fallback 兜底，
    与字段标签 ``fieldLabel`` 的配置驱动机制保持一致。
    """
    code = _section_scope(order_type_code)
    return get_section_labels_by_scope(session, [code])[code]


def get_section_layouts(session: Session, *, order_type_code: str) -> dict[str, dict]:
    code = order_type_code.strip().upper()
    if code not in {"HS", "TH", "DG"}:
        raise Validation("仅建单表单支持板块布局")
    rows = session.scalars(_sections(code))
    return {row.section_key: row.layout for row in rows if row.layout}


def save_section_labels(
    session: Session,
    *,
    order_type_code: str,
    labels: Mapping[str, str],
    layouts: Mapping[str, dict] | None = None,
    actor: str,
) -> dict[str, str]:
    """upsert 板块标题：空标题视为「恢复默认」并删除对应覆盖行；非空标题写入/更新。

    返回保存后该业务类型的完整板块标题映射（仅含已覆盖项，其余由前端 fallback 兜底）。
    传入的 ``labels`` 即该作用域的目标映射，空标题会让对应板块恢复默认显示名。
    """
    code = _section_scope(order_type_code)
    if code not in SCOPE_CODES:
        # 板块标题属于表单配置，作用域必须先在注册表登记；否则会写入前端
        # 永远读不到（scopes 接口不下发）、也无法被任何表单消费的僵尸配置。
        raise Validation(
            f"表单作用域 {code} 未按注册表登记",
            details={"field": "order_type_code", "value": order_type_code},
        )
    if not isinstance(labels, Mapping):
        raise Validation("labels 必须为对象", details={"field": "labels"})

    # 先统一校验所有 section_key 合法，避免部分写入导致的脏状态。
    normalized: dict[str, str] = {}
    for section_key, raw_label in labels.items():
        _validate_section(section_key)
        key = section_key.strip()
        label = "" if raw_label is None else str(raw_label).strip()
        normalized[key] = label

    if layouts and (code not in {"HS", "TH", "DG"} or any(not normalized.get(key) for key in layouts)):
        raise Validation("布局必须对应本次保存的建单板块")
    existing = {
        row.section_key: row
        for row in session.scalars(_sections(code))
    }

    previous = {key: existing[key].layout for key in normalized if key in existing and existing[key].layout}
    for section_key, label in normalized.items():
        row = existing.get(section_key)
        if not label:
            # 空标题：恢复默认，删除既有覆盖行（若存在）。
            if row is not None:
                session.delete(row)
            continue
        if row is None:
            row = OrderFormSectionLabel(
                order_type_code=code,
                section_key=section_key,
                label=label,
                created_by=actor,
                updated_by=actor,
            )
            session.add(row)
        else:
            row.label = label
            row.updated_by = actor
        if layouts and section_key in layouts:
            row.layout = layouts[section_key]
    session.flush()
    record_audit(
        session,
        action=AuditAction.ORDER_FORM_FIELD_CHANGE,
        entity_type="order_form_section_label",
        entity_id=code,
        actor=actor,
        before={"layouts": previous} if previous else None,
        after={"labels": dict(normalized), **({"layouts": dict(layouts)} if layouts else {})},
    )
    return get_section_labels(session, order_type_code=code)


def rename_form_section(
    session: Session, *, order_type_code: str, from_key: str, to_key: str, label: str, actor: str,
    layout: dict | None = None,
) -> dict[str, str]:
    """在同一事务中变更板块键、字段归属与标题。"""
    code = (order_type_code or "").strip().upper()
    reject_retired_form_config_access(code)
    if code not in SCOPE_CODES:
        raise Validation("表单作用域未按注册表登记", details={"field": "order_type_code", "value": order_type_code})
    _validate_section(from_key)
    _validate_section(to_key)
    source = from_key.strip()
    target = to_key.strip()
    if not label or not label.strip():
        raise Validation("板块名称不能为空", details={"field": "label"})
    if layout is None and code in {"HS", "TH", "DG"}:
        layout = get_section_layouts(session, order_type_code=code).get(source)
    layouts = {target: layout} if layout else None
    if source == target:
        return save_section_labels(session, order_type_code=code, labels={source: label}, actor=actor, layouts=layouts)

    fields = list(session.scalars(
        select(OrderFormField).where(
            OrderFormField.order_type_code == code,
            OrderFormField.section.in_((source, target)),
        ).order_by(OrderFormField.id).with_for_update()
    ).all())
    labels = get_section_labels(session, order_type_code=code)
    if target in FIELD_SECTIONS or target in labels or any(field.section == target for field in fields):
        raise Validation("板块键已存在", details={"field": "to_key", "value": target})
    source_fields = [field for field in fields if field.section == source]
    if source not in FIELD_SECTIONS and source not in labels and not source_fields:
        raise Validation("原板块不存在", details={"field": "from_key", "value": source})

    for field in source_fields:
        field.section = target
        field.updated_by = actor
    session.flush()
    for field in source_fields:
        record_audit(
            session, action=AuditAction.ORDER_FORM_FIELD_CHANGE, entity_type="order_form_field",
            entity_id=f"{code}.{field.field_key}", actor=actor,
            before={"section": source}, after={"section": target}, flush=False,
        )
    rename_layout_section(session, code, source, target, actor)
    return save_section_labels(
        session, order_type_code=code, labels={source: "", target: label}, actor=actor, layouts=layouts,
    )
