"""客户中心共用的字段规则和客户输出转换。"""
from __future__ import annotations

from collections.abc import Mapping
from datetime import date, datetime, time, timedelta
from typing import Any

from sqlalchemy import Select, func
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.parties import Customer
from app.domain.users import User

CUSTOMER_CONTACT_FIELDS = ("contact_name", "phone", "wechat", "qq")
CONTACT_FIELDS: tuple[str, ...] = (*CUSTOMER_CONTACT_FIELDS, "note")
_UNSET = object()


def party_contact_hint(phone: str | None, wechat: str | None, qq: str | None) -> str | None:
    """选择档案时仅展示一个联系方式的尾号，继续通过原档案权限查看完整资料。"""
    for label, value in (("手机", phone), ("微信", wechat), ("QQ", qq)):
        if value and (contact := value.strip()):
            suffix = contact[-4:] if len(contact) > 4 else ""
            return f"{label} ····{suffix}"
    return None


def created_range_conditions(column: Any, created_from: date | None, created_to: date | None) -> list[Any]:
    conditions = []
    if created_from is not None:
        conditions.append(column >= datetime.combine(created_from, time.min))
    if created_to is not None and created_to < date.max:
        conditions.append(column < datetime.combine(created_to + timedelta(days=1), time.min))
    return conditions


def apply_created_range(stmt: Select[Any], column: Any, created_from: date | None, created_to: date | None) -> Select[Any]:
    return stmt.where(*created_range_conditions(column, created_from, created_to))


def creation_counts(column: Any, today: date) -> tuple[Any, ...]:
    """在同一可见范围内统计历史、自然月和今日新增。"""
    return (
        func.count().label("total_count"),
        func.count().filter(*created_range_conditions(column, today.replace(day=1), today)).label("month_count"),
        func.count().filter(*created_range_conditions(column, today, today)).label("today_count"),
    )


def _normalize_extra_values(
    values: Mapping[str, Any] | None,
) -> dict[str, Any]:
    if values is None:
        return {}
    if not isinstance(values, Mapping):
        raise Validation("表单扩展字段值必须为对象", details={"field": "extra_values"})
    normalized = dict(values)
    invalid_keys = [
        key for key in normalized if not isinstance(key, str) or not key.strip()
    ]
    if invalid_keys:
        raise Validation(
            "表单扩展字段键必须为非空字符串",
            details={"field": "extra_values"},
        )
    return normalized


def _validate_owner_id(session: Session, owner_id: int | None) -> None:
    if owner_id is None:
        return
    if isinstance(owner_id, bool) or not isinstance(owner_id, int) or owner_id <= 0:
        raise Validation(
            "客户负责人 ID 必须为正整数",
            details={"field": "owner_id", "value": owner_id},
        )
    owner = session.get(User, owner_id)
    if owner is None:
        raise Validation(
            "客户负责人不存在",
            details={"field": "owner_id", "owner_id": owner_id},
        )
    if not owner.is_active:
        raise Validation(
            "客户负责人必须是启用用户",
            details={"field": "owner_id", "owner_id": owner_id},
        )


def to_customer_out(
    customer: Customer,
    *,
    activity_summary: Mapping[str, Any] | None = None,
    creator_names: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    payload = {
        "id": customer.id,
        "customer_no": customer.customer_no,
        "display_name": customer.display_name,
        "contact_name": customer.contact_name,
        "phone": customer.phone,
        "wechat": customer.wechat,
        "qq": customer.qq,
        "source": customer.source,
        "owner_id": customer.owner_id,
        "status": customer.status,
        "created_at": customer.created_at,
        "updated_at": customer.updated_at,
        "created_by": customer.created_by,
        "creator_display_name": (creator_names or {}).get(customer.created_by, customer.created_by),
        "tags": customer.tags,
        "note": customer.note,
        "merged_into_id": customer.merged_into_id,
        "extra_values": dict(customer.form_extra or {}),
        "order_roles": list((activity_summary or {}).get("order_roles", [])),
        "active_order_count": int((activity_summary or {}).get("active_order_count", 0)),
        "last_interaction_at": (activity_summary or {}).get("last_interaction_at"),
    }
    return payload
