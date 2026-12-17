"""按订单可见范围查询返点记录。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.security import CurrentUser
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.order import Order
from app.shared.orders.rebate_links import active_rebate_filter, rebate_pool_filter
from app.shared.scope import owner_scope_filter


def list_rebates(
    session: Session,
    *,
    source_order_id: int | None = None,
    user: CurrentUser | None = None,
) -> list[RebateRecord]:
    stmt = select(RebateRecord).where(active_rebate_filter())
    if user is not None and not user.is_admin:
        stmt = stmt.where(rebate_pool_filter(user.pool_ids))
    if source_order_id is not None:
        stmt = stmt.where(RebateRecord.source_order_id == source_order_id)
    scope = owner_scope_filter(Order.owner_id, user, session) if user is not None else None
    if scope is not None:
        stmt = stmt.join(Order, Order.id == RebateRecord.source_order_id).where(scope)
    return list(session.scalars(stmt.order_by(RebateRecord.id)).all())


def get_rebate(
    session: Session,
    rebate_id: int,
    *,
    user: CurrentUser | None = None,
    for_update: bool = False,
) -> RebateRecord:
    record = session.get(RebateRecord, rebate_id, with_for_update=for_update, populate_existing=for_update)
    if record is None:
        raise NotFound("返点记录不存在", details={"rebate_record_id": rebate_id})
    if user is not None:
        if not user.is_admin and not for_update and not session.scalar(
            select(RebateRecord.id).where(RebateRecord.id == rebate_id, rebate_pool_filter(user.pool_ids))
        ):
            raise NotFound("返点记录不存在", details={"rebate_record_id": rebate_id})
        scope = owner_scope_filter(Order.owner_id, user, session)
        if scope is not None:
            visible = session.scalar(
                select(RebateRecord.id)
                .join(Order, Order.id == RebateRecord.source_order_id)
                .where(RebateRecord.id == rebate_id, scope)
            )
            if visible is None:
                raise NotFound("返点记录不存在", details={"rebate_record_id": rebate_id})
    return record
