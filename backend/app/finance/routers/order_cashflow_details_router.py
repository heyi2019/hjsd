"""订单关联的手工资金流水及返点明细接口。"""
from fastapi import APIRouter, Depends
from typing import Literal
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import PERM_FINANCE_READ, PERM_ORDER_EVENT_POST, CurrentUser
from app.settings.auth.session import require_permissions
from app.finance.cashflow_schemas import OrderCashflowDetailDelete, OrderCashflowDetailOut, OrderCashflowDetailUpdate
from app.core.actor import actor_name as _actor

router = APIRouter(tags=["资金流水"])
read_order_cashflow_detail = require_permissions(PERM_FINANCE_READ)
edit_order_cashflow_detail = require_permissions(PERM_FINANCE_READ, PERM_ORDER_EVENT_POST)


@router.get("/orders/{order_id}/cashflow-details", response_model=list[OrderCashflowDetailOut])
def order_cashflow_details(order_id: int, scope: Literal["all", "manual"], db: Session = Depends(get_db), user: CurrentUser = read_order_cashflow_detail):
    from app.finance.cashflow.reads.order_details import list_details
    return list_details(db, order_id, user, scope=scope)


@router.patch("/orders/{order_id}/cashflow-details/{cashflow_id}", response_model=OrderCashflowDetailOut)
def update_order_cashflow_detail(order_id: int, cashflow_id: int, payload: OrderCashflowDetailUpdate,
                                 db: Session = Depends(get_db), user: CurrentUser = edit_order_cashflow_detail):
    from app.finance.cashflow.writes.order_details import update_detail
    return update_detail(db, order_id, cashflow_id, payload, _actor(user), user)


@router.delete("/orders/{order_id}/cashflow-details/{cashflow_id}", status_code=204, response_model=None)
def delete_order_cashflow_detail(order_id: int, cashflow_id: int, payload: OrderCashflowDetailDelete,
                                 db: Session = Depends(get_db), user: CurrentUser = edit_order_cashflow_detail):
    from app.finance.cashflow.writes.order_details import remove_detail
    remove_detail(db, order_id, cashflow_id, payload.expected, _actor(user), user)
