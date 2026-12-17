"""订单创建与查询接口。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query
from sqlalchemy.orm import Session

from app.shared.idempotency import confirmed_response, reserve_idempotency

from app.core.database import get_db
from app.core.schemas import PageOut
from app.core.security import (
    PERM_FINANCE_READ,
    PERM_ORDER_CREATE,
    PERM_ORDER_CANCEL,
    PERM_ORDER_UPDATE,
    CurrentUser,
)
from app.settings.auth.session import (
    require_permissions,
)
from app.business.orders.creation.create_schema import OrderCancelIn, OrderCreate
from app.business.orders.querying.query_params import order_ledger_filters, order_list_filters
from app.business.orders.router_outputs.output_schema import OrderLedgerPageOut, OrderLedgerSummaryOut, OrderListOut, OrderOut
from app.business.orders.router_outputs.detail_schema import OrderDetailOut
from app.shared.orders.order_access import get_order as orders_get_order
from app.business.shared.cancellation.cancellation_model import cancel_order as orders_cancel_order
from app.business.orders.creation.create_transaction import create_order_transaction
from app.business.orders.querying.query_summaries import order_ledger_summary
from app.business.orders.querying.queries import list_orders as orders_list_orders

from app.core.actor import actor_name as _actor
from ..router_outputs._shared import _order_output
from ..router_outputs.detail import _order_details_output
from ..router_outputs.list_payload import order_list_payload

router = APIRouter(tags=["ORD-01/02 订单与事件"])


read_orders = require_permissions(PERM_ORDER_CREATE, PERM_FINANCE_READ, require_all=False)
create_orders = require_permissions(PERM_ORDER_CREATE)

@router.get("/orders")
def list_orders(
    filters: dict = Depends(order_list_filters),
    order_no: str | None = Query(default=None, pattern=r"^(HS|TH|DG)\d{4,}$", max_length=32),
    include_summary: bool = Query(default=False),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    db: Session = Depends(get_db),
    _user: CurrentUser = read_orders,
) -> OrderLedgerPageOut | PageOut[OrderListOut]:
    if include_summary:
        filters = {**filters, "include_summary": True}
    if order_no is not None:
        filters = {**filters, "order_no": order_no}
    page = orders_list_orders(db, **filters, limit=limit, offset=offset, user=_user)
    rows = order_list_payload(db, page.orders, allocations=page.allocations, user=_user)
    items = [OrderListOut.model_validate(item) for item in rows]
    if page.summary is not None:
        return OrderLedgerPageOut(
            items=items, total=page.total, limit=limit, offset=offset, summary=OrderLedgerSummaryOut(**page.summary),
        )
    return PageOut[OrderListOut](items=items, total=page.total, limit=limit, offset=offset)


@router.get("/orders/ledger-summary", response_model=OrderLedgerSummaryOut)
def order_ledger_summary_endpoint(
    filters: dict = Depends(order_ledger_filters),
    db: Session = Depends(get_db),
    user: CurrentUser = read_orders,
) -> OrderLedgerSummaryOut:
    counts = order_ledger_summary(db, **filters, user=user)
    return OrderLedgerSummaryOut(**counts)

@router.post("/orders/confirmation", response_model=OrderOut | None)
def confirm_create_order(
    payload: OrderCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = create_orders,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> OrderOut | None:
    saved = confirmed_response(
        db, user_id=user.id, scope="order.create", key=idempotency_key, payload=payload,
    )
    if saved is None:
        return None
    return _order_output(orders_get_order(db, saved["id"], user))


@router.post("/orders", response_model=OrderOut, status_code=201)
def create_order(
    payload: OrderCreate,
    db: Session = Depends(get_db),
    user: CurrentUser = create_orders,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> OrderOut:
    record, previous = reserve_idempotency(db, user_id=user.id, scope="order.create", key=idempotency_key, payload=payload)
    if previous is not None:
        return _order_output(orders_get_order(db, previous["id"], user))
    order = create_order_transaction(db, payload, user=user)
    assert record is not None
    record.response = {"id": order.id}
    return _order_output(order)

@router.get("/orders/{order_id}", response_model=OrderDetailOut)
def get_order(
    order_id: int,
    db: Session = Depends(get_db),
    _user: CurrentUser = read_orders,
) -> OrderDetailOut:
    return _order_details_output(db, [orders_get_order(db, order_id, _user)], _user)[0]


@router.get("/orders/{order_id}/ledger-row", response_model=OrderListOut)
def get_order_ledger_row(
    order_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = read_orders,
) -> OrderListOut:
    order = orders_get_order(db, order_id, user)
    return OrderListOut.model_validate(order_list_payload(db, [order], user=user)[0])


@router.post("/orders/{order_id}/cancel", response_model=OrderOut)
def cancel_order(
    order_id: int,
    payload: OrderCancelIn,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_ORDER_UPDATE, PERM_ORDER_CANCEL),
) -> OrderOut:
    order = orders_cancel_order(
        db,
        order_id,
        actor=_actor(user),
        reason=payload.reason,
        form_extra=payload.form_extra,
        form_extra_scope="ORDERCANC",
        user=user,
    )
    return _order_output(order)

__all__ = ["router"]
