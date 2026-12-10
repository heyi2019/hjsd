"""工作台总览和库存通知共用的提醒配置（跨域共享原语）。"""
from __future__ import annotations

from typing import Any
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.core.errors import Validation
from app.shared.fixed_option_codes import REMINDER_CODE
from app.shared.form_field_value import field_is_required

UNSET_INVENTORY_AGING_DAYS = "UNSET"

DEFAULT_REMINDERS = {
    "inventory_aging_days": 7,
    "profit_notifications_enabled": True,
    "overdue_installments_enabled": True,
}
PROFIT_SWITCH_KEYS = ("profit_pending_enabled", "profit_allocated_enabled", "profit_modified_enabled")
LATEST_DEFAULTS = {
    "profit_pending_latest_visible": True, "profit_pending_latest_pinned": True,
    "profit_allocated_latest_visible": True, "profit_allocated_latest_pinned": False,
    "profit_modified_latest_visible": True, "profit_modified_latest_pinned": False,
    "inventory_latest_visible": True, "inventory_latest_pinned": False,
    "overdue_latest_visible": True, "overdue_latest_pinned": False,
}
REMINDER_SWITCH_KEYS = frozenset((*PROFIT_SWITCH_KEYS, *LATEST_DEFAULTS, "profit_notifications_enabled", "overdue_installments_enabled"))


def _inventory_aging_days(value: object) -> int | None:
    if not isinstance(value, str) or not value.isascii() or not value.isdecimal():
        return None
    digits = value.lstrip("0")
    if not digits or len(digits) > 3:
        return None
    days = int(digits)
    return days if days <= 365 else None


def _enabled(key: str, value: str | None) -> bool:
    if value is None:
        return LATEST_DEFAULTS.get(key, DEFAULT_REMINDERS.get(key, True))
    if value not in {"0", "1"}:
        raise Validation("业务提醒开关配置无效", details={"field": key})
    return value == "1"


def validate_reminder_options(options: list[dict[str, str]], session: Session | None = None) -> None:
    """拒绝保存无效的提醒开关和库存提醒天数。"""
    for option in options:
        if option["value"] == "profit_start_date":
            try:
                date.fromisoformat(option["label"])
            except ValueError:
                raise Validation("分润起算日期无效", details={"field": "profit_start_date"})
        if option["value"] in REMINDER_SWITCH_KEYS:
            _enabled(option["value"], option["label"])
        elif option["value"] == "inventory_aging_days" and _inventory_aging_days(option["label"]) is None:
            field = session.scalar(select(OrderFormField).where(
                OrderFormField.order_type_code == "SYSREMIND", OrderFormField.field_key == "inventoryAgingDays")) if session is not None else None
            values = {item["value"]: item["label"] for item in options}
            context = {"inventoryAgingDays": None,
                "profitNotificationsEnabled": [key for key in PROFIT_SWITCH_KEYS if _enabled(key, values.get(key, values.get("profit_notifications_enabled")))],
                "overdueInstallmentsEnabled": _enabled("overdue_installments_enabled", values.get("overdue_installments_enabled"))}
            if option["label"] != UNSET_INVENTORY_AGING_DAYS or field is None or (field.is_active and field_is_required(field, context)):
                raise Validation("库存提醒天数必须为 1 至 365 的整数", details={"field": "inventory_aging_days"})


def read_reminder_config(session: Session) -> dict[str, Any]:
    row = session.scalar(select(OptionSet).where(OptionSet.code == REMINDER_CODE))
    values = {item.get("value"): item.get("label") for item in (row.options if row else [])}
    aging_days = _inventory_aging_days(values.get("inventory_aging_days"))
    if aging_days is None and values.get("inventory_aging_days") != UNSET_INVENTORY_AGING_DAYS:
        aging_days = DEFAULT_REMINDERS["inventory_aging_days"]

    return {
        "inventory_aging_days": aging_days,
        "profit_start_date": date.fromisoformat(values["profit_start_date"]) if values.get("profit_start_date") else None,
        **{key: _enabled(key, values.get(key, values.get("profit_latest_" + key.rsplit("_", 1)[-1]) if key.startswith("profit_") else None)) for key in LATEST_DEFAULTS},
        **{key: _enabled(key, values.get(key, values.get("profit_notifications_enabled"))) for key in PROFIT_SWITCH_KEYS},
        "overdue_installments_enabled": _enabled("overdue_installments_enabled", values.get("overdue_installments_enabled")),
    }
