"""订单详情编辑中补录运营事件。"""
from sqlalchemy.orm import Session

from app.business.orders.event_processing.events import post_event
from app.business.shared.listing_state import active_listings, validate_listing_stamp
from app.core.errors import Validation
from app.core.security import CurrentUser

from .schemas import ExecutionOperationCreateItem


def apply_operation_event_creates(
    db: Session,
    order_id: int,
    items: list[ExecutionOperationCreateItem],
    actor: str,
    user: CurrentUser,
) -> None:
    """把编辑态补录的运营动作落为正式事件，并保留用户选择的时间。"""
    for item in items:
        if item.operation_type in {"CONSIGNMENT", "UNLIST"} and item.occurred_at.tzinfo is not None:
            raise Validation("上下架时间须为不带时区的本地时间")
        occurred_at = item.occurred_at.replace(tzinfo=None)
        form_extra = dict(item.form_extra or {})
        validate_listing_stamp(item.operation_type, occurred_at.date(), form_extra)
        if item.operation_type == "CONSIGNMENT":
            form_extra["listed_at"] = occurred_at.isoformat()
            form_extra_scope = "CONSIGN"
        elif item.operation_type == "UNLIST":
            if form_extra.get("platform_unlist_scope") != "SYSTEM":
                platforms = form_extra.get("consignment_platforms")
                listing_id = form_extra.get("consignment_event_id")
                if not isinstance(listing_id, int) or isinstance(listing_id, bool) or not isinstance(platforms, list) or len(platforms) != 1 or not isinstance(platforms[0], str) or (listing_id, platforms[0].strip()) not in active_listings(db, order_id):
                    raise Validation("请选择当前订单仍在上架的具体平台记录")
                form_extra["platform_unlist_scope"] = "PLATFORM"
                form_extra["consignment_platforms"] = [platforms[0].strip()]
            form_extra["platform_unlisted_at"] = occurred_at.isoformat()
            form_extra_scope = "INVOID"
        else:
            form_extra_scope = None
        event, _ = post_event(
            db,
            order_id,
            event_type="OPERATE",
            operation_type=item.operation_type,
            amount=0,
            occurred_on=occurred_at.date(),
            actor=actor,
            operator_user_ids=item.operator_user_ids,
            note=item.note,
            form_extra=form_extra,
            form_extra_scope=form_extra_scope,
            user=user,
        )
        # post_event 的 posted_at 是登记时间；详情编辑必须使用用户选定的运营时间。
        event.occurred_on = occurred_at.date()
        event.posted_at = occurred_at
        event.updated_by = actor
