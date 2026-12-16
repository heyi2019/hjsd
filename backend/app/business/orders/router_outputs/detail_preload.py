"""订单详情批量读取：集中加载导出所需关联数据。"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.business.shared.cancellation.installment_cancellation import CANCELLABLE_INSTALLMENT_STATUSES, pending_cancellation_blocks
from app.core.security import CurrentUser, PERM_AUDIT_READ, PERM_FINANCE_READ
from app.domain.attachments import Attachment
from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.installment import Installment, InstallmentSchedule
from app.domain.trade_models.order import Order, OrderEvent
from app.business.profit_allocation.terms import MatchedRule
from app.shared.orders.rebate_links import rebate_timestamps
from app.business.orders.router_outputs._shared import _operator_names


@dataclass
class DetailBatch:
    events: dict[int, list[OrderEvent]] = field(default_factory=lambda: defaultdict(list))
    cashflows: dict[int, list[Cashflow]] = field(default_factory=lambda: defaultdict(list))
    rebates: dict[int, list[RebateRecord]] = field(default_factory=lambda: defaultdict(list))
    installments: dict[int, list[Installment]] = field(default_factory=lambda: defaultdict(list))
    installment_cancel_blocks: dict[int, str] = field(default_factory=dict)
    schedules: dict[int, list[InstallmentSchedule]] = field(default_factory=lambda: defaultdict(list))
    attachments: dict[tuple[str, str], list[Attachment]] = field(default_factory=lambda: defaultdict(list))
    audits: dict[str, list[AuditLog]] = field(default_factory=lambda: defaultdict(list))
    rebate_times: dict[str, datetime] = field(default_factory=dict)
    profit_rules: dict[int, MatchedRule] = field(default_factory=dict)
    operator_names: dict[int, str] = field(default_factory=dict)
    pool_codes: dict[int, str] = field(default_factory=dict)


def load_detail_batch(db: Session, orders: Sequence[Order], user: CurrentUser) -> DetailBatch:
    ids = [order.id for order in orders]
    data = DetailBatch()
    from app.business.profit_allocation.rules import rules_for_orders
    data.profit_rules = rules_for_orders(db, orders)
    events = db.scalars(select(OrderEvent).where(OrderEvent.order_id.in_(ids)).order_by(OrderEvent.occurred_on, OrderEvent.id)).all()
    for event in events:
        data.events[event.order_id].append(event)
    for start in range(0, len(events), 500):
        data.operator_names.update(_operator_names(db, events[start:start + 500]))
    if user.has(PERM_FINANCE_READ):
        flows = db.scalars(select(Cashflow).where(Cashflow.order_id.in_(ids)).order_by(Cashflow.occurred_on, Cashflow.id)).all()
        for flow in flows:
            data.cashflows[flow.order_id].append(flow)
        for start in range(0, len(flows), 500):
            data.operator_names.update(_operator_names(db, flows[start:start + 500]))
        rebates = db.scalars(select(RebateRecord).where(RebateRecord.source_order_id.in_(ids)).order_by(RebateRecord.id)).all()
        for rebate in rebates:
            data.rebates[rebate.source_order_id].append(rebate)
        for start in range(0, len(rebates), 500):
            data.rebate_times.update(rebate_timestamps(db, list(rebates[start:start + 500])))
    pool_ids = {flow.pool_id for flows in data.cashflows.values() for flow in flows}
    if user.has(PERM_FINANCE_READ):
        pool_ids.update(event.pool_id for event in events if event.pool_id is not None and user.can_see_pool(event.pool_id))
    data.pool_codes = dict(db.execute(select(Pool.id, Pool.code).where(Pool.id.in_(pool_ids))).all()) if pool_ids else {}
    installments = db.scalars(select(Installment).where(Installment.order_id.in_(ids)).order_by(Installment.id.desc())).all()
    for installment in installments:
        data.installments[installment.order_id].append(installment)
    data.installment_cancel_blocks = pending_cancellation_blocks(
        db, [item.id for item in installments if item.status in CANCELLABLE_INSTALLMENT_STATUSES],
    )
    latest_ids = [items[0].id for items in data.installments.values()]
    if latest_ids:
        for schedule in db.scalars(select(InstallmentSchedule).where(InstallmentSchedule.installment_id.in_(latest_ids)).order_by(InstallmentSchedule.period_no)).all():
            data.schedules[schedule.installment_id].append(schedule)
    refs = {("order", order.order_no) for order in orders}
    refs.update(("order_event", event.event_no) for event in events)
    refs.update(("installment", item.inst_no) for item in installments)
    if user.has(PERM_FINANCE_READ):
        refs.update(("cashflow", item.flow_no) for flows in data.cashflows.values() for item in flows)
    if refs:
        ref_list = list(refs)
        for start in range(0, len(ref_list), 5000):
            statement = select(Attachment).where(
                Attachment.deleted_at.is_(None),
                tuple_(Attachment.entity_type, Attachment.entity_id).in_(ref_list[start:start + 5000]),
            )
            for attachment in db.scalars(statement).all():
                data.attachments[(attachment.entity_type, attachment.entity_id)].append(attachment)
    if user.has(PERM_AUDIT_READ):
        for audit in db.scalars(select(AuditLog).where(AuditLog.entity_type == "order", AuditLog.entity_id.in_([order.order_no for order in orders])).order_by(AuditLog.id)).all():
            data.audits[audit.entity_id].append(audit)
    return data
