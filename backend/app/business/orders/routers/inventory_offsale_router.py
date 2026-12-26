"""库存出库及平台下架的事务入口。"""
from typing import Annotated

from fastapi import APIRouter, Depends, Header
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.core.errors import PermissionDenied
from app.core.security import PERM_INVENTORY_CANCEL, PERM_INVENTORY_READ, PERM_ORDER_EVENT_POST, PERM_ORDER_UPDATE, CurrentUser
from app.settings.auth.session import require_permissions
from app.shared.idempotency import complete_idempotency, reserve_idempotency
from app.shared.orders.order_access import get_order as orders_get_order
from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn, InventoryOffsaleOut, InventoryRefundOption
from app.business.orders.actions.inventory_offsale import execute_inventory_offsale, inventory_refund_option

router = APIRouter(tags=["ORD-01/02 订单与事件"])
update_orders = require_permissions(PERM_ORDER_UPDATE, PERM_INVENTORY_CANCEL, require_all=False)


@router.get("/orders/{order_id}/inventory-refund-option")
def read_inventory_refund_option(
    order_id: int,
    db: Session = Depends(get_db),
    user: CurrentUser = require_permissions(PERM_INVENTORY_READ, PERM_INVENTORY_CANCEL, PERM_ORDER_EVENT_POST),
) -> InventoryRefundOption | None:
    return inventory_refund_option(db, orders_get_order(db, order_id, user))


@router.post("/orders/{order_id}/inventory-offsale")
def inventory_offsale(
    order_id: int,
    payload: InventoryOffsaleIn,
    db: Session = Depends(get_db),
    user: CurrentUser = update_orders,
    *, idempotency_key: Annotated[str, Header(alias="Idempotency-Key")],
) -> dict[str, bool]:
    """平台下架与库存出库共用一次请求事务。"""
    order = orders_get_order(db, order_id, user)
    if order.order_type == "DG" and not user.has(PERM_ORDER_UPDATE):
        raise PermissionDenied("当前角色无权编辑代挂订单")
    if order.order_type != "DG" and not user.has(PERM_INVENTORY_CANCEL):
        raise PermissionDenied("当前角色无权取消入库及退款")
    if not user.has(PERM_ORDER_EVENT_POST):
        raise PermissionDenied("当前角色无权登记库存下架事件")
    if payload.pool_id is not None and not user.can_see_pool(payload.pool_id):
        raise PermissionDenied("当前角色无权访问该资金账户")
    record, replay = reserve_idempotency(db, user_id=user.id, scope=f"orders/{order_id}/inventory-offsale", key=idempotency_key, payload=payload)
    if replay is not None:
        return replay
    execute_inventory_offsale(db, order, payload, user)
    complete_idempotency(record, InventoryOffsaleOut(ok=True))
    return {"ok": True}
