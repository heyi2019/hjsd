"""库存出库及平台下架的事务入口。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.actor import actor_name as _actor
from app.core.database import get_db
from app.core.errors import PermissionDenied, Validation
from app.core.security import PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE, CurrentUser
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.domain.enums import CONSIGNMENT_ORDER_TYPE
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.settings.auth.session import require_permissions
from app.shared.audit import record_audit
from app.shared.form_field_rules import validate_form_extra
from app.shared.idempotency import complete_idempotency, reserve_idempotency
from app.shared.order_access import get_order as orders_get_order
from app.business.orders import schemas
from app.business.orders.events import post_event as orders_post_event
from app.business.shared.cancellation_model import cancel_order as orders_cancel_order

router = APIRouter(tags=["ORD-01/02 订单与事件"])
update_orders = require_permissions(PERM_ORDER_UPDATE)


@router.post("/orders/{order_id}/inventory-offsale")
def inventory_offsale(
    order_id: int,
    payload: schemas.InventoryOffsaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = update_orders,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> dict[str, bool]:
    """平台下架与库存出库共用一次请求事务。"""
    order = orders_get_order(db, order_id, user)
    if not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("当前角色无权登记库存下架事件")
    if payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
        raise PermissionDenied("当前角色无权访问该资金账户")
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/inventory-offsale", key=idempotency_key, payload=payload)
    if replay is not None:
        return replay
    order = db.execute(
        select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)
    ).scalar_one()
    if order.account_id is None:
        raise Validation("订单未关联库存账号")
    if payload.unlisted_at.tzinfo is not None or payload.unlisted_at.date() != payload.occurred_on:
        raise Validation("下架时间须为本地时间且日期须与业务日期一致")
    if not payload.reason.strip():
        raise Validation("取消必须填写原因")
    form_scope = "INVOID" if order.order_type == CONSIGNMENT_ORDER_TYPE else "INVREFUND"
    field_context = {
        "reason": payload.reason, "amount": payload.amount, "pool_id": payload.pool_id,
        "offset_event_id": payload.offset_event_id, "operator_user_ids": payload.operator_user_ids,
        "occurred_on": payload.occurred_on, "unlisted_at": payload.unlisted_at,
        "listing_id": "SYSTEM" if order.order_type == CONSIGNMENT_ORDER_TYPE else None,
    }
    checked_extra = validate_form_extra(
        db, order_type_code=form_scope, values=payload.form_extra, context=field_context,
    )
    events = list(db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id)).all())
    if order.order_type != "DG":
        if payload.amount is None:
            raise Validation("请填写退回金额")
        if payload.amount > 0:
            if payload.pool_id is None or payload.offset_event_id is None:
                raise Validation("有退款时必须选择资金账户和买入流水")
            offset = next((event for event in events if event.is_posted and event.id == payload.offset_event_id and event.event_type == "BUY"), None)
            if offset is None:
                raise Validation("取消入库必须选择本订单的买入流水")
        account = db.scalar(select(Account).where(Account.id == order.account_id).with_for_update())
        if account is None or account.status != "WAITING":
            raise Validation("只有在库账号才能取消入库")
    unlisted: set[tuple[str, str]] = set()
    system_unlisted_event_ids: set[str] = set()
    for event in events:
        extra = event.form_extra or {}
        if event.event_type == "OPERATE" and extra.get("operation_type") == "UNLIST":
            if extra.get("consignment_event_id") is not None:
                if extra.get("platform_unlist_scope") == "SYSTEM":
                    system_unlisted_event_ids.add(str(extra["consignment_event_id"]))
            for platform in extra.get("consignment_platforms") or []:
                unlisted.add((str(extra.get("consignment_event_id")), str(platform).strip()))
    extra_base = {**checked_extra, "platform_unlist_scope": "SYSTEM", "platform_unlisted_at": payload.unlisted_at.isoformat(timespec="minutes")}
    for event in events:
        extra = event.form_extra or {}
        if event.event_type != "OPERATE" or extra.get("operation_type") != "CONSIGNMENT":
            continue
        platforms = extra.get("consignment_platforms") or []
        for platform in platforms:
            if str(event.id) in system_unlisted_event_ids:
                continue
            if (str(event.id), str(platform).strip()) in unlisted:
                continue
            orders_post_event(db, order.id, event_type="OPERATE", operation_type="UNLIST",
                occurred_on=payload.occurred_on, actor=_actor(user), operator_user_ids=payload.operator_user_ids,
                note="系统下架同步取消寄售平台上架", form_extra_scope=form_scope, form_extra_context=field_context,
                form_extra={**extra_base, "platform_unlist_scope": "SYSTEM" if order.order_type == CONSIGNMENT_ORDER_TYPE else "PLATFORM", "consignment_event_id": event.id, "consignment_platforms": [platform]}, user=user)
    if order.order_type == CONSIGNMENT_ORDER_TYPE:
        orders_cancel_order(db, order.id, actor=_actor(user), reason=payload.reason,
            form_extra=extra_base, form_extra_scope="INVOID", form_extra_context=field_context, user=user)
    else:
        if payload.amount > 0:
            orders_post_event(db, order.id, event_type="CANCEL", amount=payload.amount,
                occurred_on=payload.occurred_on, actor=_actor(user), pool_id=payload.pool_id,
                portion=payload.portion, offset_event_id=payload.offset_event_id, reason=payload.reason,
                operator_user_ids=payload.operator_user_ids,
                form_extra=checked_extra, form_extra_scope=form_scope, form_extra_context=field_context,
                note="取消入库，冲销买入", user=user)
        if order.status != "CANCELLED":
            before = {"order_status": order.status, "account_status": account.status}
            order.status = transition(ORDER_TRANSITIONS, order.status, "CANCEL", entity="订单")
            account.status = transition(ACCOUNT_TRANSITIONS, account.status, "VOID", entity="账号")
            order.form_extra = {
                **(order.form_extra or {}), **checked_extra,
                "platform_unlisted_at": payload.unlisted_at.isoformat(timespec="minutes"),
            }
            order.updated_by = account.updated_by = _actor(user)
            record_audit(db, action="ORDER_CANCEL", entity_type="inventory_cancel", entity_id=order.order_no,
                actor=_actor(user), before=before, after={"order_status": order.status, "account_status": account.status}, reason=payload.reason)
    complete_idempotency(record, schemas.InventoryOffsaleOut(ok=True))
    return {"ok": True}
