"""按订单可见范围查询返点记录。"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import NotFound
from app.core.security import CurrentUser
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.orders.rebate_links import active_rebate_filter, rebate_audit_evidence, rebate_links_match, rebate_pool_filter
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


def rebate_proof_flows(session: Session, records: list[RebateRecord], user: CurrentUser) -> dict[str, str]:
    """仅为已授权的返点匹配同订单唯一入账流水。缺失回指时复核创建审计。"""
    if not records or not (user.is_admin or (
        user.has("finance.read") and user.has_any(("cashflow.read", "finance.detail.read"))
    )):
        return {}
    orders = {record.rebate_no: record.source_order_id for record in records}
    linked: dict[str, tuple[OrderEvent, Cashflow | None] | None] = {}
    for event, flow in session.execute(
        select(OrderEvent, Cashflow).outerjoin(Cashflow, (
            (Cashflow.source_type == "ORDER_EVENT") & (Cashflow.source_id == OrderEvent.event_no)
        )).where(OrderEvent.source_type == "REBATE", OrderEvent.event_type == "REBATE",
                 OrderEvent.source_id.in_(orders.keys()))
    ):
        number = event.source_id
        if orders.get(number) == event.order_id:
            linked[number] = (event, flow) if number not in linked else None
    missing = {key: order for key, order in orders.items()
               if key not in linked or (linked[key] is not None and linked[key][1] is None)}
    for number, pair in rebate_audit_evidence(session, missing).verified.items():
        if number not in linked or linked[number][0].id == pair[0].id:
            linked[number] = pair
    result = {}
    for record in records:
        pair = linked.get(record.rebate_no)
        if not pair or pair[1] is None:
            continue
        event, flow = pair
        if (user.can_see_pool(flow.pool_id) and flow.amount == event.amount == record.amount
                and rebate_links_match(event, flow, order_id=record.source_order_id, rebate_no=record.rebate_no)):
            result[record.rebate_no] = flow.flow_no
    return result
