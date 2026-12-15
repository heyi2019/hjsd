"""合作方档案输出及创建人名称装配。"""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from sqlalchemy.orm import Session

from app.customers.counterparty.counterparty_schemas import CounterpartyOut
from app.domain.parties import Counterparty
from app.shared.user_identity import actor_display_names


def to_counterparty_out(
    counterparty: Counterparty,
    *, creator_names: Mapping[str, str] | None = None,
) -> dict[str, Any]:
    """合作方输出：直接返回已建档的完整联系方式。"""
    payload = {
        "id": counterparty.id,
        "counterparty_no": counterparty.counterparty_no,
        "display_name": counterparty.display_name,
        "type": counterparty.type,
        "contact_name": counterparty.contact_name,
        "phone": counterparty.phone,
        "wechat": counterparty.wechat,
        "qq": counterparty.qq,
        "source": counterparty.source,
        "status": counterparty.status,
        "merged_into_id": counterparty.merged_into_id,
        "note": counterparty.note,
        "created_at": counterparty.created_at,
        "created_by": counterparty.created_by,
        "creator_display_name": (creator_names or {}).get(counterparty.created_by, counterparty.created_by),
        "extra_values": dict(counterparty.form_extra or {}),
    }
    return payload


def _counterparty_output(db: Session, item: Counterparty, creator_names: dict[str, str] | None = None) -> CounterpartyOut:
    if creator_names is None:
        creator_names = actor_display_names(db, [item.created_by] if item.created_by else [])
    return CounterpartyOut.model_validate(to_counterparty_out(item, creator_names=creator_names))
