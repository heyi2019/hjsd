"""每个表单按端保存整窗布局。保留键以 @ 开头，普通板块键只允许字母开头。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session
from app.core.write_revision import check_revision, write_revision

from app.core.errors import Validation
from app.domain.enums import AuditAction
from app.domain.form_scopes import SCOPE_CODES
from app.domain.trade_models.form_config import OrderFormSectionLabel
from app.shared.audit import record_audit
from app.shared.forms.form_field_rules import reject_retired_form_config_access
from .schemas import DeviceLayout

LAYOUT_KEYS = {"pc": "@pc", "h5": "@h5"}


def _check_scope(scope: str) -> None:
    reject_retired_form_config_access(scope)
    if scope not in SCOPE_CODES:
        raise Validation("未登记的表单作用域")


def _query(scope: str):
    _check_scope(scope)
    return select(OrderFormSectionLabel).where(
        OrderFormSectionLabel.order_type_code == scope,
        OrderFormSectionLabel.section_key.in_(LAYOUT_KEYS.values()),
    )


def read_layouts(db: Session, scope: str) -> dict[str, dict]:
    return {row.section_key[1:]: row.layout for row in db.scalars(_query(scope)) if row.layout}


def save_layout(db: Session, scope: str, layout: DeviceLayout, actor: str, *, expected: dict | None | object = ...) -> dict:
    _check_scope(scope)
    key = LAYOUT_KEYS[layout.device]
    # 两端只锁定各自的行。初次并发创建也走相同的唯一约束。
    db.execute(insert(OrderFormSectionLabel).values(
        order_type_code=scope, section_key=key, label=layout.device, created_by=actor, updated_by=actor,
    ).on_conflict_do_nothing(index_elements=["order_type_code", "section_key"]))
    row = db.scalars(_query(scope).where(OrderFormSectionLabel.section_key == key).with_for_update().execution_options(populate_existing=True)).one()
    before = row.layout
    if expected is not ...:
        check_revision(write_revision(expected), write_revision(before), "设备布局")
    row.layout = layout.model_dump(exclude_none=True)
    row.updated_by = actor
    db.flush()
    record_audit(db, action=AuditAction.ORDER_FORM_FIELD_CHANGE, entity_type="order_form_layout",
                 entity_id=f"{scope}.{layout.device}", actor=actor, before=before, after=row.layout)
    return row.layout


def rename_layout_section(db: Session, scope: str, source: str, target: str, actor: str) -> None:
    for row in db.scalars(_query(scope).order_by(OrderFormSectionLabel.section_key).with_for_update()):
        sections = dict((row.layout or {}).get("sections", {}))
        if source not in sections:
            continue
        before = row.layout
        sections[target] = sections.pop(source)
        row.layout = {**before, "sections": sections}
        row.updated_by = actor
        record_audit(db, action=AuditAction.ORDER_FORM_FIELD_CHANGE, entity_type="order_form_layout",
                     entity_id=f"{scope}.{row.section_key[1:]}", actor=actor, before=before, after=row.layout)
