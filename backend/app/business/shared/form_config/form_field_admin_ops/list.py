"""表单字段列表查询。"""
from __future__ import annotations
from sqlalchemy import or_, select
from sqlalchemy.orm import Session
from app.domain.trade_models.form_config import OrderFormField
from app.domain.form_scopes import REQUIRED_CORE_FIELDS
from app.shared.forms.form_field_rules import reject_retired_form_config_access


def ordered_fields():
    """单表单和快捷入口使用同一投影，不加载审计字段及 ORM 实体。"""
    f = OrderFormField
    return select(
        f.id, f.order_type_code, f.field_key, f.label, f.field_type, f.options, f.flow_direction,
        f.required, f.required_when, f.is_active, f.sort_order, f.locked, f.is_custom, f.section,
        f.override_allowed, f.input_rules, f.note,
    ).order_by(f.sort_order, f.id)


def list_order_form_fields(
    session: Session, *, order_type_code: str, include_inactive: bool = True
):
    code = order_type_code.strip().upper()
    reject_retired_form_config_access(code)
    stmt = ordered_fields().where(OrderFormField.order_type_code == code)
    if code == "SYSPOOL":
        stmt = stmt.where(OrderFormField.field_key != "pool_type")
    if not include_inactive:
        stmt = stmt.where(or_(OrderFormField.is_active.is_(True), OrderFormField.field_key.in_(REQUIRED_CORE_FIELDS.get(code, ()))))
    return session.execute(stmt).all()
