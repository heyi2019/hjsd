"""工作室消息规则。仅在既有业务权限内选择接收人，模板不参与来源识别。"""
from __future__ import annotations

import json
import re
from datetime import timedelta

from sqlalchemy import or_, select

from app.core.errors import Validation
from app.core.time import now_second
from app.domain.notifications import Notification
from app.domain.users import User

GROUPS = {
    "PROFIT_PENDING": "profit_pending", "PROFIT_ALLOCATED": "profit_allocated",
    "PROFIT_REMOVED": "profit_removed", "INVENTORY_AGING": "inventory",
    "INSTALLMENT_DUE": "due", "INSTALLMENT_OVERDUE": "overdue",
    "INSTALLMENT_FOLLOWUP": "followup", "INSTALLMENT_MISSED": "missed",
    "DEPOSIT_OUTSTANDING": "deposit", "PROOF_NOTIFY": "proof",
}
RULE_KEYS = {"notify_" + key for key in (*GROUPS.values(), "profit_modified")}
REPEATABLE = {"inventory", "due", "overdue", "followup", "missed", "deposit", "profit_pending"}
TOKENS = re.compile(r"\{(编号|标题|原文|日期)\}")


def parse_rule(group: str, raw: str) -> dict:
    try:
        data = json.loads(raw)
    except (ValueError, TypeError, RecursionError):
        raise Validation("消息规则格式错误") from None
    switches = set() if group in {"profit_pending", "profit_allocated", "profit_modified", "overdue"} else {"enabled"}
    if group in {"profit_removed", "followup", "missed", "proof"}:
        switches.update(("visible", "pinned"))
    switches.add("showRead")
    if group == "profit_pending":
        switches.add("autoRead")
    if not isinstance(data, dict) or data.keys() - switches - {"audience", "roles", "users", "repeat", "title", "body"}:
        raise Validation("消息规则包含未知配置")
    if any(type(data[key]) is not bool for key in switches & data.keys()):
        raise Validation("消息开关必须为布尔值")
    modes = audience_modes(data)
    allowed = {"default", "roles", "users"}
    if group in {"inventory", "due", "overdue"}:
        allowed.add("operator")
    if group in {"inventory", "due", "overdue", "profit_pending", "deposit"}:
        allowed.add("owner")
    if not modes or any(not isinstance(mode, str) or mode not in allowed for mode in modes) or len(set(modes)) != len(modes):
        raise Validation("消息接收范围无效")
    for key in ("roles", "users"):
        values = data.get(key, [])
        if not isinstance(values, list) or len(values) > 100 or (key in modes and not values):
            raise Validation("请选择接收人员或角色")
        for value in values:
            valid = (type(value) is int and 0 < value < 2**31) if key == "users" else (
                isinstance(value, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,32}", value))
            if not valid:
                raise Validation("接收人员或角色无效")
    interval = data.get("repeat", 0)
    if type(interval) is not int or not 0 <= interval <= 365 or ("repeat" in data and group not in REPEATABLE - {"inventory"}):
        raise Validation("重复间隔应为 1 至 365 天，不重复填 0")
    for field, limit in (("title", 64), ("body", 400)):
        text = data.get(field, "")
        if not isinstance(text, str) or len(text) > limit or (text and (not text.strip() or not text.isprintable())):
            raise Validation("消息模板长度或字符无效")
        if re.search(r"[{}]", TOKENS.sub("", text)):
            raise Validation("模板仅支持 {编号}、{标题}、{原文}、{日期}")
    return data


def rule_for(config, group):
    return config.get("notification_rules", {}).get(group, {})


def audience_modes(rule):
    value = rule.get("audience", "default")
    return value if isinstance(value, list) else [value]


def matches_list(rule, user):
    modes = audience_modes(rule)
    return ("users" in modes and user.id in rule["users"]) or (
        "roles" in modes and bool(set(user.roles).intersection(rule["roles"])))


def accepts(rule, user):
    return bool(set(audience_modes(rule)) - {"users", "roles"}) or matches_list(rule, user)


def audience_filter(rule, user, owner, operator=None):
    modes = audience_modes(rule)
    if "default" in modes or matches_list(rule, user):
        return True
    if "operator" in modes and operator is not None:
        condition = operator([user.id])
        return or_(owner, condition) if "owner" in modes else condition
    return owner if "owner" in modes else False


def recipients(db, rule, ids):
    """个人事件只能在业务候选人中筛选。"""
    modes = audience_modes(rule)
    if not ids or "default" in modes:
        return ids
    conditions = []
    if "roles" in modes:
        conditions.append(User.role.in_(rule["roles"]))
    if "users" in modes:
        conditions.append(User.id.in_(rule["users"]))
    if not conditions:
        return set()
    return set(db.scalars(select(User.id).where(User.id.in_(ids), User.is_active, or_(*conditions))))


def still_notified(rule):
    interval = rule.get("repeat")
    if not interval:
        return True
    return or_(Notification.read_at.is_(None), Notification.read_at > now_second() - timedelta(days=interval))


def show_read(config, group):
    return rule_for(config, group).get("showRead", group not in {
        "profit_allocated", "profit_modified", "profit_removed", "proof"})


def apply_template(item, config):
    group = GROUPS.get(item.notification_type)
    if group == "profit_allocated" and item.title == "订单分润已修改":
        group = "profit_modified"
    item.hide_after_read = not show_read(config, group)
    rule = rule_for(config, group)
    values = {"编号": item.entity_id, "标题": item.title, "原文": item.message, "日期": item.created_at.date().isoformat()}
    if rule.get("title"):
        item.title = TOKENS.sub(lambda m: values[m[1]], rule["title"])
    if rule.get("body"):
        item.message = TOKENS.sub(lambda m: values[m[1]], rule["body"])
    if rule.get("title") and item.title != item.message:
        item.message = item.title + " · " + item.message
