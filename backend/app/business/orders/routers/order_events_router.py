"""订单事件与客户角色接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Header
from app.domain.enums import IN_STOCK_ORDER_TYPES
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound, PermissionDenied, Validation
from app.core.state_machine import ACCOUNT_TRANSITIONS, ORDER_TRANSITIONS, transition
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_ORDER_EVENT_POST,
    PERM_ORDER_UPDATE,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.audit import record_audit
from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.business.orders import schemas
from app.shared.order_access import get_order as orders_get_order
from app.business.shared.operations.consignment import post_consignment_operation
from app.business.orders.create_roles.roles import add_customer_role
from app.business.orders.events import post_event as orders_post_event
from app.business.shared.operations.sale import apply_sale_details, sale_form_context

from app.core.actor import actor_name as _actor
from ..router_outputs._shared import (
    _order_output,
    _operator_names,
    _event_output,
    cancellable_by_event,
)

router = APIRouter(tags=["ORD-01/02 订单与事件"])


post_events = require_permissions(
    PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST, require_all=False
)
update_orders = require_permissions(PERM_ORDER_UPDATE)


def _assert_event_replay_pool_access(db: Session, replay: dict, user: CurrentUser) -> None:
    pool_ids = {replay["event"]["pool_id"]}
    if replay["cashflow_no"] is not None:
        flow = db.scalar(select(Cashflow).where(Cashflow.flow_no == replay["cashflow_no"]))
        if flow is None:
            raise NotFound("资金流水不存在")
        pool_ids.add(flow.pool_id)
    for pool_id in pool_ids:
        if pool_id is not None and not user.can_see_pool(pool_id):
            raise NotFound("资金账户不存在", details={"pool_id": pool_id})


@router.post("/orders/{order_id}/stock-sale", response_model=schemas.EventPostResult, status_code=201)
def stock_sale(
    order_id: int,
    payload: schemas.StockSaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = post_events,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> schemas.EventPostResult:
    orders_get_order(db, order_id, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/stock-sale", key=idempotency_key, payload=payload)
    if replay is not None:
        _assert_event_replay_pool_access(db, replay, user)
        return schemas.EventPostResult.model_validate(replay)
    apply_sale_details(db, order_id, customer_input=payload.customer_input,
                       delivery_form_extra=payload.delivery_form_extra, user=user)
    field_context = sale_form_context(payload.customer_input, payload.delivery_form_extra)
    field_context.update({
        "sale_amount": payload.sale_amount,
        "bound_phone": payload.bound_phone if payload.bound_phone is not None else field_context["bound_phone"],
        "bound_phone_owner": payload.bound_phone_owner if payload.bound_phone_owner is not None else field_context["bound_phone_owner"],
    })
    event, flow = orders_post_event(
        db, order_id, event_type="SELL", sale_mode="FULL", amount=payload.amount,
        occurred_on=payload.occurred_on, actor=_actor(user), pool_id=payload.pool_id,
        portion="PROFIT", operator_user_ids=payload.operator_user_ids, note=payload.note,
        bound_phone=field_context["bound_phone"], bound_phone_owner=field_context["bound_phone_owner"],
        form_extra={**(payload.form_extra or {}), **({"sale_amount": str(payload.sale_amount)} if payload.sale_amount is not None else {})},
        form_extra_context=field_context,
        user=user,
    )
    events = list(db.scalars(select(OrderEvent).where(OrderEvent.order_id == event.order_id)).all())
    result = schemas.EventPostResult(event=_event_output(event, _operator_names(db, [event]), cancellable_by_event(events)),
                                      cashflow_no=flow.flow_no if flow else None)
    complete_idempotency(record, result)
    return result


@router.post("/orders/{order_id}/events", response_model=schemas.EventPostResult, status_code=201)
def post_event(
    order_id: int,
    payload: schemas.EventCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_events,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> schemas.EventPostResult:
    order = orders_get_order(db, order_id, user)
    event_type = payload.event_type.strip().upper()
    if user.has(PERM_FINANCE_ORDER_EVENT_POST) and not user.has(PERM_ORDER_EVENT_POST):
        if event_type not in {"BUY", "SELL"}:
            raise PermissionDenied(
                "财务只能登记买号或售出事件",
                details={"allowed_event_types": ["BUY", "SELL"], "event_type": event_type},
            )
    if payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
        raise NotFound("资金账户不存在", details={"pool_id": payload.pool_id})
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/events", key=idempotency_key, payload=payload)
    if replay is not None:
        _assert_event_replay_pool_access(db, replay, user)
        return schemas.EventPostResult.model_validate(replay)
    if payload.finalize_sale_cancel:
        order = db.execute(select(Order).where(Order.id == order.id).with_for_update().execution_options(populate_existing=True)).scalar_one()
        offset = db.get(OrderEvent, payload.offset_event_id) if payload.offset_event_id else None
        account = db.scalar(select(Account).where(Account.id == order.account_id).with_for_update()) if order.account_id else None
        latest_sell_id = db.scalar(select(OrderEvent.id).where(
            OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
        ).order_by(OrderEvent.id.desc()).limit(1))
        if order.order_type not in IN_STOCK_ORDER_TYPES or event_type != "CANCEL" or offset is None or offset.order_id != order.id or offset.event_type != "SELL" or not offset.is_posted or offset.id != latest_sell_id or account is None or account.status != "SOLD" or order.status != "COMPLETED":
            raise Validation("取消售出必须选择该订单已售出的流水")
    operation_type = (payload.operation_type or "").strip().upper()
    if event_type == "OPERATE" and operation_type == "UNLIST" and str((payload.form_extra or {}).get("platform_unlist_scope") or "").strip().upper() == "SYSTEM":
        raise Validation("本系统下架请通过下架操作执行")
    if event_type == "OPERATE" and operation_type in {"CONSIGNMENT", "UNLIST"}:
        event, flow = post_consignment_operation(
            db,
            order_id,
            operation_type=operation_type,
            occurred_on=payload.occurred_on,
            actor=_actor(user),
            note=payload.note,
            reason=payload.reason,
            operator_user_ids=payload.operator_user_ids,
            form_extra=payload.form_extra,
            form_extra_scope="CONSIGN" if operation_type == "CONSIGNMENT" else "INVOID",
            user=user,
        )
    else:
        form_scope = None
        if event_type == "CANCEL":
            offset = db.get(OrderEvent, payload.offset_event_id) if payload.offset_event_id else None
            form_scope = "INVREFUND" if offset is not None and offset.event_type == "BUY" else "ORDERCANC"
        event, flow = orders_post_event(
            db,
            order_id,
            event_type=event_type,
            sale_mode=payload.sale_mode,
            operation_type=payload.operation_type,
            rebate_type=payload.rebate_type,
            amount=payload.amount,
            occurred_on=payload.occurred_on,
            actor=_actor(user),
            pool_id=payload.pool_id,
            portion=payload.portion,
            delivery_direction=payload.delivery_direction,
            offset_event_id=payload.offset_event_id,
            reason=payload.reason,
            operator_user_ids=payload.operator_user_ids,
            note=payload.note,
            bound_phone=payload.bound_phone,
            bound_phone_owner=payload.bound_phone_owner,
            form_extra_scope=form_scope,
            form_extra=payload.form_extra,
            user=user,
        )
    if payload.finalize_sale_cancel and order.status == "COMPLETED":
        before = {"order_status": order.status, "account_status": account.status}
        order.status = transition(ORDER_TRANSITIONS, order.status, "CANCEL_SELL", entity="订单")
        account.status = transition(ACCOUNT_TRANSITIONS, account.status, "CANCEL_SELL", entity="账号")
        order.updated_by = account.updated_by = _actor(user)
        record_audit(db, action="ORDER_CANCEL", entity_type="sale_cancel", entity_id=order.order_no,
            actor=_actor(user), before=before, after={"order_status": order.status, "account_status": account.status}, reason=payload.reason)
    # 刚提交的事件要能立刻显示「还能冲多少」：把同订单事件一并取出算余额。
    order_events = list(
        db.scalars(select(OrderEvent).where(OrderEvent.order_id == event.order_id)).all()
    )
    result = schemas.EventPostResult(
        event=_event_output(event, _operator_names(db, [event]), cancellable_by_event(order_events)),
        cashflow_no=flow.flow_no if flow else None,
    )
    complete_idempotency(record, result)
    return result
@router.post("/orders/{order_id}/customer-roles", response_model=schemas.OrderOut)
def add_order_customer_role(
    order_id: int,
    payload: schemas.CustomerRoleInput,
    db: Session = Depends(get_db),
    user: CurrentUser = update_orders,
) -> schemas.OrderOut:
    """向已有订单追加客户角色（如库存售出时把买家挂到来源单）。"""
    add_customer_role(
        db, order_id, payload.customer_id, payload.role,
        actor=_actor(user), user=user,
    )
    order = orders_get_order(db, order_id, user)
    return _order_output(order)

__all__ = ["router"]
