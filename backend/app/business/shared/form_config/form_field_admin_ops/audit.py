"""表单字段配置的审计快照。"""
from typing import Any

from app.domain.trade_models.form_config import OrderFormField


def field_audit_snapshot(definition: OrderFormField) -> dict[str, Any]:
    return {
        "label": definition.label,
        "field_type": definition.field_type,
        "options": definition.options,
        "required": definition.required,
        "required_when": definition.required_when,
        "sort_order": definition.sort_order,
        "input_rules": definition.input_rules,
        "note": definition.note,
        "section": definition.section,
        "flow_direction": definition.flow_direction,
        "override_allowed": definition.override_allowed,
        "is_active": definition.is_active,
        "is_custom": definition.is_custom,
        "locked": definition.locked,
    }
