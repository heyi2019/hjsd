"""shared.orders.order_access：带负责人范围校验的订单读取（跨域共享原语）。

原在 `app/orders/_shared.py::get_order`，被 orders / finance / policy /
installments 四个域直接引用。放在 orders 下导致 policy 反向依赖 orders
（形成 `orders ↔ policy` 双向环）。

归位理由（满足 shared 层三条判据）：
1. 被 ≥2 个业务域直接引用；
2. 自身不属于任何单一域——它只是「按当前用户可见范围读取订单」；
3. 只依赖 core（CurrentUser / owner_scope_ids / NotFound）与 domain（Order ORM）。

**口径不变**：可见性判定仍是 owner_scope + is_admin，与迁移前逐字一致。
本模块只读不写，不产生任何业务单据。
"""
from __future__ import annotations

from collections.abc import Sequence
from typing import TypeGuard

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.security import CurrentUser
from app.shared.scope import owner_scope_ids
from app.domain.trade_models.order import Order


def get_order(session: Session, order_id: int, user: CurrentUser | None = None, *, for_update: bool = False) -> Order:
    """按 ID 读取订单，并校验当前用户对其的可见范围。

    不可见时抛 NotFound（不暴露「存在但无权查看」）。
    """
    if for_update:
        order = session.scalar(select(Order).where(Order.id == order_id).with_for_update()
                               .execution_options(populate_existing=True))
    else:
        order = session.get(Order, order_id)
    if order is None:
        raise NotFound(f"订单 {order_id} 不存在", details={"order_id": order_id})
    assert_orders_visible(session, [order], user)
    return order


def _needs_owner_check(user: CurrentUser | None) -> TypeGuard[CurrentUser]:
    return user is not None and user.owner_scope != "ALL" and not user.is_admin


def lock_visible_order(session: Session, order_id: int, user: CurrentUser | None) -> Order:
    """受限用户先验权，避免锁住不可见订单。等待行锁后按最新归属再验权。"""
    if _needs_owner_check(user):
        get_order(session, order_id, user)
    return get_order(session, order_id, user, for_update=True)


def assert_orders_visible(session: Session, orders: Sequence[Order], user: CurrentUser | None) -> None:
    """对已读取的订单统一校验范围，批量场景只解析一次团队成员。"""
    if not orders or not _needs_owner_check(user):
        return
    visible_ids = owner_scope_ids(session, user) or set()
    for order in orders:
        if visible_ids.isdisjoint(order.business_operator_ids):
            raise NotFound(f"订单 {order.id} 不存在", details={"order_id": order.id})


def lock_order_reference(session: Session, order_id: int, user: CurrentUser | None = None) -> None:
    """关联写入与日期平移、交接按同一顺序锁订单，再按锁后归属核查权限。"""
    # 只引用订单的写入可以并行，交接、日期平移、分润和结算仍须等它们结束。
    order = session.scalar(
        select(Order).where(Order.id == order_id).with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    if order is None:
        raise NotFound(f"订单 {order_id} 不存在", details={"order_id": order_id})
    assert_orders_visible(session, [order], user)


__all__ = ["get_order", "lock_visible_order", "assert_orders_visible", "lock_order_reference"]
