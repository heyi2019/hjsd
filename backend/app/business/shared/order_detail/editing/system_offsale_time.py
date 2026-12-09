"""订单详情中本系统下架时间的联动和审计。"""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

from fastapi.encoders import jsonable_encoder
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit

from .events import EventEdit


@dataclass(frozen=True)
class SystemOffsaleTimeChange:
    original_time: datetime
    new_time: datetime
    linked_events: tuple[OrderEvent, ...]
    selected_event_ids: frozenset[int]


def _unlisting_time(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed if parsed.tzinfo is None else None


def prepare_system_offsale_time_change(
    db: Session, order: Order, changes: list[EventEdit],
) -> SystemOffsaleTimeChange | None:
    """识别同一次本系统出库产生的下架事件并锁定关联记录。"""
    extra = order.form_extra or {}
    if order.order_type != "DG" or order.status != "CANCELLED":
        return None
    selected = [change for change in changes if change.item.occurred_at is not None
                and change.event.event_type == "OPERATE"
                and (change.event.form_extra or {}).get("operation_type") == "UNLIST"
                and (change.event.form_extra or {}).get("platform_unlist_scope") == "SYSTEM"]
    if not selected:
        return None
    if any(change.item.occurred_at.tzinfo is not None for change in selected):
        raise Validation("本系统下架时间须为不带时区的本地时间")
    original = _unlisting_time(extra.get("platform_unlisted_at"))
    if (extra.get("platform_unlist_scope") != "SYSTEM" or original is None
            or any(_unlisting_time((change.event.form_extra or {}).get("platform_unlisted_at")) != original
                   for change in selected)):
        raise Validation("本系统下架记录与订单下架时间不一致，请先核对")
    times = {change.item.occurred_at for change in selected}
    if len(times) != 1:
        raise Validation("同一次本系统下架的时间必须一致")
    new_time = times.pop()
    if new_time == original:
        return None
    siblings = db.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE", OrderEvent.is_posted.is_(True),
    ).with_for_update()).all()
    linked = tuple(event for event in siblings if (event.form_extra or {}).get("operation_type") == "UNLIST"
                   and (event.form_extra or {}).get("platform_unlist_scope") == "SYSTEM"
                   and _unlisting_time((event.form_extra or {}).get("platform_unlisted_at")) == original)
    return SystemOffsaleTimeChange(
        original_time=original,
        new_time=new_time,
        linked_events=linked,
        selected_event_ids=frozenset(change.event.id for change in selected),
    )


def apply_system_offsale_time_change(
    db: Session, order: Order, change: SystemOffsaleTimeChange, actor: str,
) -> None:
    """同步同次下架事件与订单出库时间，分别保留审计。"""
    for event in change.linked_events:
        if event.id in change.selected_event_ids:
            continue
        before = {"occurred_at": change.original_time.isoformat(), "form_extra": jsonable_encoder(event.form_extra)}
        event.occurred_on = change.new_time.date()
        event.posted_at = change.new_time
        event.form_extra = {**(event.form_extra or {}), "platform_unlisted_at": change.new_time.isoformat()}
        event.updated_by = actor
        record_audit(db, action="ORDER_UPDATE", entity_type="inventory_event_edit", entity_id=event.id,
                     actor=actor, before=before,
                     after={"occurred_at": change.new_time.isoformat(), "form_extra": jsonable_encoder(event.form_extra)})
    order.form_extra = {**(order.form_extra or {}), "platform_unlisted_at": change.new_time.isoformat()}
    order.updated_by = actor
    record_audit(db, action="ORDER_UPDATE", entity_type="inventory_cancel", entity_id=order.order_no,
                 actor=actor, before={"platform_unlisted_at": change.original_time.isoformat()},
                 after={"platform_unlisted_at": change.new_time.isoformat()})
