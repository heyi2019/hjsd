"""按上架事件和平台计算当前有效寄售记录。"""
from collections.abc import Iterable, Mapping
from datetime import date, datetime, time
from typing import Any
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.trade_models.order import OrderEvent


def operation_platform_text(operation_type: str | None, extra: dict[str, Any]) -> str:
    """运营事件显示其平台名称快照；本系统下架显示实际目标。"""
    if operation_type == "UNLIST" and extra.get("platform_unlist_scope") == "SYSTEM":
        return "本系统"
    labels = extra.get("consignment_platform_labels")
    labels = labels if isinstance(labels, dict) else {}
    platforms = extra.get("consignment_platforms")
    if not isinstance(platforms, list):
        return ""
    return "、".join(
        labels.get(value.strip()) or value.strip()
        for value in platforms if isinstance(value, str) and value.strip()
    )


def validate_unique_platforms(platforms: object) -> None:
    if isinstance(platforms, list):
        names = [value.strip() for value in platforms if isinstance(value, str) and value.strip()]
        if len(names) != len(set(names)):
            raise Validation("同一上架记录不能重复选择平台")


def active_listings_from_events(events: Iterable[Any]) -> set[tuple[int, str]]:
    """统一写入校验与详情读取的上架状态，接受已查询的 ORM 或响应事件。"""
    events = [event for event in events if event.event_type == "OPERATE" and event.is_posted]
    listings: set[tuple[int, str]] = set()
    for event in events:
        extra = event.form_extra or {}
        if extra.get("operation_type") != "CONSIGNMENT":
            continue
        platforms = extra.get("consignment_platforms")
        if isinstance(platforms, list):
            listings.update((event.id, value.strip()) for value in platforms if isinstance(value, str) and value.strip())
    system_unlisted: set[str] = set()
    unlisted_platforms: dict[str, set[str]] = {}
    for event in events:
        extra = event.form_extra or {}
        if extra.get("operation_type") != "UNLIST":
            continue
        event_id = str(extra.get("consignment_event_id"))
        if extra.get("platform_unlist_scope") == "SYSTEM":
            system_unlisted.add(event_id)
        else:
            platforms = extra.get("consignment_platforms")
            if isinstance(platforms, list):
                unlisted_platforms.setdefault(event_id, set()).update(
                    value.strip() for value in platforms if isinstance(value, str) and value.strip()
                )
    active = set()
    for listing_id, platform in listings:
        key = str(listing_id)
        if key not in system_unlisted and platform not in unlisted_platforms.get(key, ()):
            active.add((listing_id, platform))
    return active


def active_listings(db: Session, order_id: int) -> set[tuple[int, str]]:
    events = db.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order_id, OrderEvent.event_type == "OPERATE", OrderEvent.is_posted.is_(True)
    )).all()
    return active_listings_from_events(events)


def require_unlisted_inventory(db: Session, order_id: int) -> None:
    """普通退款没有下架目标和操作人，不能把在架账号直接作废。"""
    if active_listings(db, order_id):
        raise Validation("账号仍在上架，请先下架或通过取消入库一并处理")


def validate_listing_stamp(action: str | None, day: date, extra: Mapping[str, Any]) -> None:
    """业务日负责归期，明确填写的上下架时间不能另指一天。历史仅有日期的记录仍有效。"""
    key = {"CONSIGNMENT": "listed_at", "UNLIST": "platform_unlisted_at"}.get(action or "")
    if not key or extra.get(key) in (None, ""):
        return
    try:
        stamp = datetime.fromisoformat(extra[key])
    except (TypeError, ValueError) as exc:
        raise Validation("上下架时间格式无效", details={"field": key}) from exc
    if stamp.tzinfo is not None or stamp.date() != day:
        raise Validation("上下架时间须为本地时间且日期须与业务日期一致", details={"field": key})


def _explicit_time(value: object) -> time | None:
    if not isinstance(value, str) or len(value) <= 10:
        return None
    try:
        return datetime.fromisoformat(value).time()
    except ValueError:
        return None


def check_unlisting_time(listing: OrderEvent, day: date, extra: dict[str, Any]) -> None:
    """日期按事件业务日。双方明确登记时刻才比较日内先后，避免把补录时间当成上架时间。"""
    start = _explicit_time((listing.form_extra or {}).get("listed_at"))
    end = _explicit_time(extra.get("platform_unlisted_at"))
    if day < listing.occurred_on or (day == listing.occurred_on and start and end and end < start):
        raise Validation("下架时间不能早于上架时间", details={"field": "platform_unlisted_at"})


def validate_edited_listing_times(db: Session, order_id: int, changed: set[int]) -> None:
    """核对本次更正涉及的上架与所有关联下架，允许同时平移两端。"""
    if not changed:
        return
    rows = db.scalars(select(OrderEvent).where(
        OrderEvent.order_id == order_id, OrderEvent.event_type == "OPERATE", OrderEvent.is_posted.is_(True),
    )).all()
    listings = {str(row.id): row for row in rows if (row.form_extra or {}).get("operation_type") == "CONSIGNMENT"}
    for row in rows:
        extra = row.form_extra or {}
        if extra.get("operation_type") == "UNLIST":
            listing = listings.get(str(extra.get("consignment_event_id")))
            if listing is not None and (row.id in changed or listing.id in changed):
                check_unlisting_time(listing, row.occurred_on, extra)


def check_listing_intervals(events: Iterable[OrderEvent], exit_on: date | None,
                            exit_at: datetime | None = None) -> None:
    """按登记顺序逐平台核对再次上架，已结束的寄售也不能晚于整单退出。"""
    ends: dict[str, tuple[date, time | None]] = {}
    for event in events:
        if event.event_type != "OPERATE":
            continue
        extra = event.form_extra or {}
        action = extra.get("operation_type")
        if action not in {"CONSIGNMENT", "UNLIST"}:
            continue
        if action == "CONSIGNMENT" and exit_on:
            if event.occurred_on > exit_on:
                raise Validation("退出库存日期不能早于上架日期")
            if exit_at is not None:
                check_unlisting_time(event, exit_on, {"platform_unlisted_at": exit_at.isoformat()})
        for code in extra.get("consignment_platforms") or []:
            platform = code.strip()
            if action == "UNLIST":
                ends[platform] = event.occurred_on, _explicit_time(extra.get("platform_unlisted_at"))
            elif platform in ends:
                day, end = ends[platform]
                start = _explicit_time(extra.get("listed_at"))
                if event.occurred_on < day or (event.occurred_on == day and start and end and start < end):
                    raise Validation("同一平台再次上架时间不能早于上次下架时间", details={"field": "listed_at"})
