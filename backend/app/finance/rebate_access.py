"""返点可见性查询及编辑前关联锁定。"""
from __future__ import annotations

from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.errors import Conflict, NotFound, Validation
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.order import OrderEvent
from app.shared.order_access import lock_order_reference
from app.shared.rebate_links import active_rebate_filter, rebate_audit_evidence
from app.shared.scope import owner_scope_filter


def list_rebates(
    session: Session,
    *,
    source_order_id: int | None = None,
    user: CurrentUser | None = None,
) -> list[RebateRecord]:
    from app.domain.trade_models.order import Order

    stmt = select(RebateRecord).where(active_rebate_filter())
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
        from app.domain.trade_models.order import Order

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


class LockedRebate(NamedTuple):
    record: RebateRecord
    event: OrderEvent
    flow: Cashflow


def lock_rebate_links(
    session: Session,
    rebate_id: int,
    *,
    user: CurrentUser | None = None,
) -> LockedRebate:
    # 与订单日期平移和详情编辑统一锁顺序：订单 → 账户 → 返点 → 事件 → 流水。
    visible = get_rebate(session, rebate_id, user=user)
    source_order_id = visible.source_order_id
    lock_order_reference(session, source_order_id)
    audited = rebate_audit_evidence(session, {visible.rebate_no: source_order_id}).verified.get(visible.rebate_no)
    direct_events = list(session.scalars(select(OrderEvent).where(
        OrderEvent.order_id == source_order_id, OrderEvent.event_type == "REBATE",
        OrderEvent.source_type == CashflowSourceType.REBATE.value, OrderEvent.source_id == visible.rebate_no,
    )).all())
    if len(direct_events) > 1 or (direct_events and audited and direct_events[0].id != audited[0].id):
        raise Validation("返点关联事件不唯一，请先核对", details={"rebate_record_id": rebate_id})
    candidate_event = direct_events[0] if direct_events else audited[0] if audited else None
    if candidate_event is None:
        raise Validation("返点关联事件缺失，无法确认原流水，请先核对", details={"rebate_record_id": rebate_id})
    direct_flows = list(session.scalars(select(Cashflow).where(
        Cashflow.source_type == CashflowSourceType.ORDER_EVENT.value, Cashflow.source_id == candidate_event.event_no,
    )).all())
    if len(direct_flows) > 1 or (direct_flows and audited and direct_flows[0].id != audited[1].id):
        raise Validation("返点关联流水不唯一，请先核对", details={"rebate_record_id": rebate_id})
    candidate_flow = direct_flows[0] if direct_flows else audited[1] if audited else None
    if candidate_flow is None:
        raise Validation("返点关联流水缺失，请先核对", details={"rebate_record_id": rebate_id})
    event_id, event_no = candidate_event.id, candidate_event.event_no
    flow_id, pool_id = candidate_flow.id, candidate_flow.pool_id
    session.scalars(select(Pool.id).where(Pool.id == pool_id).with_for_update(key_share=True)).one()
    record = get_rebate(session, rebate_id, user=user, for_update=True)
    if record.source_order_id != source_order_id:
        raise Conflict("返点来源订单已变化，请刷新后重试")
    if user is not None and not user.can_see_pool(pool_id):
        raise NotFound("返点记录不存在", details={"rebate_record_id": rebate_id})
    action_event = session.scalar(select(OrderEvent).where(OrderEvent.id == event_id).with_for_update().execution_options(populate_existing=True))
    flow = session.scalar(select(Cashflow).where(Cashflow.id == flow_id).with_for_update().execution_options(populate_existing=True))
    if (action_event is None or flow is None or action_event.order_id != source_order_id
            or action_event.event_no != event_no or action_event.event_type != "REBATE" or not action_event.is_posted
            or action_event.source_type not in (None, "", "REBATE") or action_event.source_id not in (None, "", record.rebate_no)
            or flow.order_id != source_order_id or flow.direction != "IN" or flow.category != "REBATE"
            or flow.source_type != "ORDER_EVENT" or flow.source_id not in (None, "", action_event.event_no)
            or flow.pool_id != pool_id):
        raise Conflict("返点关联信息已变化或不匹配，请先核对")
    if (action_event.source_type != "REBATE" or not action_event.source_id or not flow.source_id) and not audited:
        raise Validation("返点关联缺失且没有可靠审计凭据，请先核对", details={"rebate_record_id": rebate_id})
    if session.scalar(select(Cashflow.id).where(
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        Cashflow.source_id == flow.flow_no,
    )) is not None:
        raise Validation("已冲销的返点不能编辑或删除", details={"rebate_record_id": rebate_id})
    if action_event.amount != record.amount or flow.amount != record.amount:
        raise Validation("返点金额与关联事件或流水不一致，请先核对", details={"rebate_record_id": rebate_id})
    return LockedRebate(record, action_event, flow)


