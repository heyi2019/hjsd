"""按订单权限读取合约，写入时依次锁定订单和合约。"""
from __future__ import annotations
from app.core.security import CurrentUser
from app.shared.scope import owner_scope_filter
from app.shared.orders.order_access import assert_orders_visible
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.errors import NotFound
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order


class MissingInstallmentOrder(NotFound):
    """已找到合约，但关联订单缺失。"""


def get_installment(
    session: Session, installment_id: int, user: CurrentUser | None = None, *, for_update: bool = False,
) -> Installment:
    item = session.get(Installment, installment_id)
    if item is None:
        raise NotFound(
            f"分期合约 {installment_id} 不存在", details={"installment_id": installment_id}
        )
    if user is not None:
        scope = owner_scope_filter(Order.owner_id, user, session)
        visible = session.scalar(
            select(Order.id).where(Order.id == item.order_id, scope)
        ) if scope is not None else True
        if not visible:
            raise NotFound(
                f"分期合约 {installment_id} 不存在",
                details={"installment_id": installment_id},
            )
    if for_update:
        # 明细编辑、收退款与发薪都先锁订单，避免合约和流水反向等待。
        parent = session.scalar(select(Order).where(Order.id == item.order_id).with_for_update()
                                .execution_options(populate_existing=True))
        if parent is None:
            raise MissingInstallmentOrder("分期合约所属订单不存在")
        assert_orders_visible(session, [parent], user)
        item = session.execute(
            select(Installment).where(Installment.id == installment_id)
            .with_for_update().execution_options(populate_existing=True)
        ).scalar_one_or_none()
        if item is None:
            raise NotFound(f"分期合约 {installment_id} 不存在", details={"installment_id": installment_id})
    return item
