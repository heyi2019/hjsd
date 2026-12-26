"""订单事件与客户角色接口。"""

from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import NotFound, PermissionDenied
from app.core.security import (
    PERM_FINANCE_ORDER_EVENT_POST,
    PERM_ORDER_EVENT_POST,
    PERM_INVENTORY_SALE,
    PERM_ORDER_LINK_CUSTOMER, PERM_ORDER_LINK_COUNTERPARTY, PERM_CUSTOMER_READ, PERM_COUNTERPARTY_READ,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import OrderEvent
from app.shared.idempotency import reserve_idempotency, complete_idempotency
from app.business.orders.participant_schema import CounterpartyRoleInput, CustomerRoleInput
from app.business.orders.router_outputs.output_schema import OrderOut
from app.business.orders.event_processing.event_schema import EventCreate, EventPostResult
from app.business.orders.actions.stock_sale_schema import StockSaleIn
from app.business.orders.event_processing.event_registration import register_order_event
from app.business.orders.event_processing.event_scenarios import require_order_action
from app.business.orders.actions.stock_sale import execute_stock_sale
from app.shared.orders.order_access import get_order as orders_get_order
from app.business.orders.creation.create_roles.roles import add_counterparty_role, add_customer_role

from app.core.actor import actor_name as _actor
from ..router_outputs._shared import (
    _order_output,
    _operator_names,
    _event_output,
)
from app.business.shared.cancellation.refund_basis import commission_receipts
from app.business.shared.cancellation.cancellation_model import cancellable_by_event

router = APIRouter(tags=["ORD-01/02 订单与事件"])


post_events = require_permissions(
    PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST, require_all=False
)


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


def _event_post_result(db: Session, event: OrderEvent, flow: Cashflow | None) -> EventPostResult:
    events = list(db.scalars(select(OrderEvent).where(OrderEvent.order_id == event.order_id)).all())
    return EventPostResult(
        event=_event_output(event, _operator_names(db, [event]), cancellable_by_event(events, commission_receipts(db, events))),
        cashflow_no=flow.flow_no if flow else None,
    )


@router.post("/orders/{order_id}/stock-sale", response_model=EventPostResult, status_code=201)
def stock_sale(
    order_id: int,
    payload: StockSaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = post_events,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> EventPostResult:
    if not user.has(PERM_INVENTORY_SALE):
        raise PermissionDenied("没有库存售出权限")
    require_order_action(user, "SELL")
    orders_get_order(db, order_id, user)
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/stock-sale", key=idempotency_key, payload=payload)
    if replay is not None:
        _assert_event_replay_pool_access(db, replay, user)
        return EventPostResult.model_validate(replay)
    event, flow = execute_stock_sale(db, order_id, payload, user)
    result = _event_post_result(db, event, flow)
    complete_idempotency(record, result)
    return result


@router.post("/orders/{order_id}/events", response_model=EventPostResult, status_code=201)
def post_event(
    order_id: int,
    payload: EventCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = post_events,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> EventPostResult:
    event_type = payload.event_type.strip().upper()
    require_order_action(user, event_type)
    order = orders_get_order(db, order_id, user)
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
        return EventPostResult.model_validate(replay)
    event, flow = register_order_event(db, order, payload, user)
    result = _event_post_result(db, event, flow)
    complete_idempotency(record, result)
    return result


@router.post("/orders/{order_id}/customer-roles", response_model=OrderOut)
def add_order_customer_role(
    order_id: int,
    payload: CustomerRoleInput,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_ORDER_LINK_CUSTOMER, PERM_CUSTOMER_READ),
) -> OrderOut:
    """向已有订单追加客户角色（如库存售出时把买家挂到来源单）。"""
    add_customer_role(
        db, order_id, payload.customer_id, payload.role,
        actor=_actor(user), user=user,
    )
    order = orders_get_order(db, order_id, user)
    return _order_output(order)


@router.post("/orders/{order_id}/counterparty-roles", response_model=OrderOut)
def add_order_counterparty_role(
    order_id: int,
    payload: CounterpartyRoleInput,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_ORDER_LINK_COUNTERPARTY, PERM_COUNTERPARTY_READ),
) -> OrderOut:
    add_counterparty_role(db, order_id, payload.counterparty_id, payload.role, actor=_actor(user), user=user)
    return _order_output(orders_get_order(db, order_id, user))

__all__ = ["router"]
