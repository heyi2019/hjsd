"""订单关联的手工资金流水及返点明细接口。"""
from fastapi import APIRouter, Depends
from typing import Literal
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.security import PERM_FINANCE_DETAIL_READ, PERM_ORDER_EVENT_POST, CurrentUser
from app.settings.auth.session import require_permissions
from app.finance.cashflow.reads.order_details import detail_summary, list_details
from app.finance.cashflow.cashflow_schemas import OrderCashflowDetailOut, OrderCashflowDetailsOut, OrderCashflowDetailUpdate
from app.finance.order_details.order_cashflow_edit import update_detail
from app.core.actor import actor_name as _actor

router = APIRouter(tags=["资金流水"])
read_order_cashflow_detail = require_permissions(PERM_FINANCE_DETAIL_READ)
edit_order_cashflow_detail = require_permissions(PERM_FINANCE_DETAIL_READ, PERM_ORDER_EVENT_POST)


@router.get("/orders/{order_id}/cashflow-details", response_model=OrderCashflowDetailsOut | list[OrderCashflowDetailOut])
def order_cashflow_details(order_id: int, scope: Literal["all", "manual"], include_summary: bool = False,
                           db: Session = Depends(get_db), user: CurrentUser = read_order_cashflow_detail):
    items = list_details(db, order_id, user, scope=scope)
    return {"items": items, "summary": detail_summary(items)} if include_summary else items


@router.patch("/orders/{order_id}/cashflow-details/{cashflow_id}", response_model=OrderCashflowDetailOut)
def update_order_cashflow_detail(order_id: int, cashflow_id: int, payload: OrderCashflowDetailUpdate,
                                 db: Session = Depends(get_db), user: CurrentUser = edit_order_cashflow_detail):
    return update_detail(db, order_id, cashflow_id, payload, _actor(user), user)
