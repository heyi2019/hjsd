"""工作台总览和库存通知共用的提醒配置（跨域共享原语）。"""
from __future__ import annotations

import re
from typing import Any
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domain.options import OptionSet
from app.domain.trade_models.form_config import OrderFormField
from app.core.errors import Validation
from app.core.money import to_money
from app.shared.notification_rules import RULE_KEYS, parse_rule
from app.shared.options.fixed_option_codes import REMINDER_CODE
from app.shared.forms.form_field_value import field_is_required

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
    "deposit_latest_visible": True, "deposit_latest_pinned": False,
    "due_latest_visible": True, "due_latest_pinned": False,
    "overdue_latest_visible": True, "overdue_latest_pinned": False,
}
AUTO_READ_KEYS = ("auto_read_inventory", "auto_read_installment", "auto_read_deposit")
AUDIENCE_KEYS = ("inventory_owner_only", "installment_owner_only", "deposit_creator_only")
INVENTORY_DAY_KEYS = {"HS": "inventory_hs_days", "TH": "inventory_th_days", "DG": "inventory_dg_days"}
REMINDER_DAY_KEYS = frozenset({
    "installment_due_days", "deposit_overdue_days", "deposit_holding_days",
    "inventory_repeat_days", *INVENTORY_DAY_KEYS.values(),
})
DISPLAY_TEXT_LIMITS = {"inbox_title": 12, "inbox_empty": 40, "audit_title": 12}
REMINDER_SWITCH_KEYS = frozenset(("audit_action_code", "audit_entity_code", "audit_auto_count", *AUTO_READ_KEYS, *AUDIENCE_KEYS, *PROFIT_SWITCH_KEYS, *LATEST_DEFAULTS, "profit_notifications_enabled", "overdue_installments_enabled"))
INVENTORY_AGE_LEVEL_KEYS = frozenset({"inventory_age_green_max", "inventory_age_yellow_max"})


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


def _age_limits(levels: dict[str, str]) -> tuple[int, int] | None:
    if set(levels) != INVENTORY_AGE_LEVEL_KEYS or any(
        not isinstance(value, str) or not value.isascii() or not value.isdecimal() or len(value) > 5
        for value in levels.values()
    ):
        return None
    green, yellow = int(levels["inventory_age_green_max"]), int(levels["inventory_age_yellow_max"])
    return (green, yellow) if 0 <= green < yellow <= 36500 else None


def inventory_age_options_query():
    return select(OptionSet.options).where(OptionSet.code == REMINDER_CODE)


def inventory_age_limits(options: list[dict] | None) -> tuple[int, int] | None:
    return _age_limits({item["value"]: item.get("label") for item in options or []
                        if item.get("value") in INVENTORY_AGE_LEVEL_KEYS})


def validate_reminder_options(options: list[dict[str, str]], session: Session | None = None) -> None:
    """拒绝保存无效的提醒开关和库存提醒天数。"""
    levels = {item["value"]: item["label"] for item in options if item["value"] in INVENTORY_AGE_LEVEL_KEYS}
    allowed = RULE_KEYS | DISPLAY_TEXT_LIMITS.keys() | REMINDER_SWITCH_KEYS | REMINDER_DAY_KEYS | INVENTORY_AGE_LEVEL_KEYS | {
        "inventory_aging_days", "inventory_cost_limit", "profit_start_date",
    }
    if any(item["value"] not in allowed or set(item) - {"value", "label"} for item in options):
        raise Validation("业务提醒配置项无效")
    if levels and _age_limits(levels) is None:
        raise Validation("库存预警天数须为整数，绿色上限小于黄色上限，且不超过 36500 天")
    for option in options:
        if option["value"] in RULE_KEYS:
            parse_rule(option["value"][7:], option["label"])
        limit = DISPLAY_TEXT_LIMITS.get(option["value"])
        if limit and (not option["label"].strip() or len(option["label"]) > limit or not option["label"].isprintable()):
            raise Validation(f"界面文案须为 1 至 {limit} 个可显示字符", details={"field": option["value"]})
        if option["value"] == "inventory_cost_limit":
            amount = option["label"]
            if not re.fullmatch(r"[0-9]{1,16}(?:[.][0-9]{1,2})?", amount) or to_money(amount) <= 0:
                raise Validation("库存金额上限须为正数，最多 16 位整数和 2 位小数")
        if option["value"] in REMINDER_DAY_KEYS:
            if option["value"] == "installment_due_days" and option["label"] == "0":
                continue
            if _inventory_aging_days(option["label"]) is None:
                raise Validation("提醒天数须为 1 至 365 的整数，分期提前天数允许为 0", details={"field": option["value"]})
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
    return parse_reminder_config(row)


def parse_reminder_config(row: OptionSet | None) -> dict[str, Any]:
    values = {item.get("value"): item.get("label") for item in (row.options if row else [])}
    aging_days = _inventory_aging_days(values.get("inventory_aging_days"))
    if aging_days is None and values.get("inventory_aging_days") != UNSET_INVENTORY_AGING_DAYS:
        aging_days = DEFAULT_REMINDERS["inventory_aging_days"]

    config = {
        "inventory_cost_limit": to_money(values["inventory_cost_limit"]) if values.get("inventory_cost_limit") else None,
        "inventory_aging_days": aging_days,
        "inventory_days_by_type": {
            code: days for code, key in INVENTORY_DAY_KEYS.items()
            if (days := _inventory_aging_days(values.get(key))) is not None
        },
        **{key: _enabled(key, values.get(key, "0")) for key in (*AUDIENCE_KEYS, *AUTO_READ_KEYS)},
        **{key: 0 if key == "installment_due_days" and values.get(key) == "0"
           else _inventory_aging_days(values.get(key)) for key in REMINDER_DAY_KEYS},
        "profit_start_date": date.fromisoformat(values["profit_start_date"]) if values.get("profit_start_date") else None,
        **{key: _enabled(key, values.get(key, values.get("profit_latest_" + key.rsplit("_", 1)[-1]) if key.startswith("profit_") else None)) for key in LATEST_DEFAULTS},
        **{key: _enabled(key, values.get(key, values.get("profit_notifications_enabled"))) for key in PROFIT_SWITCH_KEYS},
        "overdue_installments_enabled": _enabled("overdue_installments_enabled", values.get("overdue_installments_enabled")),
    }

    rules = {key[7:]: parse_rule(key[7:], raw) for key, raw in values.items() if key in RULE_KEYS}
    config["notification_rules"] = rules
    for group, parent in (("profit_removed", "profit_modified"), ("followup", "due"), ("missed", "overdue"), ("proof", None)):
        for flag in ("visible", "pinned"):
            config[f"{group}_latest_{flag}"] = rules.get(group, {}).get(flag,
                config.get(f"{parent}_latest_{flag}", flag == "visible"))
    config["profit_removed_enabled"] = rules.get("profit_removed", {}).get("enabled", config["profit_modified_enabled"])
    return config
