"""订单详情批量读取：集中加载导出所需关联数据。"""
from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterator, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from itertools import batched, chain

from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from app.core.security import (
    CurrentUser, PERM_AUDIT_READ, PERM_FINANCE_DETAIL_READ, PERM_FINANCE_READ,
    PERM_INSTALLMENT_READ, PERM_REBATE_READ,
)
from app.domain.attachments import Attachment
from app.domain.foundation import AuditLog, Pool
from app.domain.trade_models.cashflow import Cashflow
from app.business.shared.cancellation.refund_basis import commission_receipts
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
    schedules: dict[int, list[InstallmentSchedule]] = field(default_factory=lambda: defaultdict(list))
    attachments: dict[tuple[str, str], list[Attachment]] = field(default_factory=lambda: defaultdict(list))
    audits: dict[str, list[AuditLog]] = field(default_factory=lambda: defaultdict(list))
    rebate_times: dict[str, datetime] = field(default_factory=dict)
    profit_rules: dict[int, MatchedRule] = field(default_factory=dict)
    operator_names: dict[int, str] = field(default_factory=dict)
    receipts: dict = field(default_factory=dict)
    pool_codes: dict[int, str] = field(default_factory=dict)
    pool_names: dict[int, str] = field(default_factory=dict)

    def attachment_refs(self, order: Order, user: CurrentUser) -> Iterator[tuple[str, str]]:
        """预载与输出共用附件范围，防止回流文件和详情的可见性不一致。"""
        yield "order", order.order_no
        for event in self.events.get(order.id, ()):
            if event.pool_id is None or (user.has(PERM_FINANCE_READ) and user.can_see_pool(event.pool_id)):
                yield "order_event", event.event_no
        if user.has(PERM_INSTALLMENT_READ):
            for item in self.installments.get(order.id, ()):
                yield "installment", item.inst_no
        if user.has(PERM_FINANCE_READ) and user.has(PERM_FINANCE_DETAIL_READ):
            for flow in self.cashflows.get(order.id, ()):
                if flow.pool_id is not None and user.can_see_pool(flow.pool_id):
                    yield "cashflow", flow.flow_no


def _load_financial_details(
    db: Session, ids: list[int], user: CurrentUser, events: Sequence[OrderEvent], data: DetailBatch,
) -> Sequence[Cashflow]:
    """只加载可展示的明细。保留同单完整流水链，装配时再按资金账户权限过滤。"""
    flows = db.scalars(select(Cashflow).where(Cashflow.order_id.in_(ids)).order_by(Cashflow.occurred_on, Cashflow.id)).all()
    for flow in flows:
        data.cashflows[flow.order_id].append(flow)
    if user.has(PERM_REBATE_READ):
        rebates = db.scalars(select(RebateRecord).where(RebateRecord.source_order_id.in_(ids)).order_by(RebateRecord.id)).all()
        for rebate in rebates:
            data.rebates[rebate.source_order_id].append(rebate)
        data.rebate_times = rebate_timestamps(db, rebates, order_events=events)
    pool_ids = {flow.pool_id for flow in flows if user.can_see_pool(flow.pool_id)}
    pool_ids.update(event.pool_id for event in events if event.pool_id is not None and user.can_see_pool(event.pool_id))
    if pool_ids:
        for pool_id, code, name in db.execute(select(Pool.id, Pool.code, Pool.name).where(Pool.id.in_(pool_ids))):
            data.pool_codes[pool_id] = code
            data.pool_names[pool_id] = name
    return flows


def _load_installments(db: Session, ids: list[int], data: DetailBatch) -> None:
    installments = db.scalars(select(Installment).where(Installment.order_id.in_(ids)).order_by(Installment.id.desc())).all()
    for installment in installments:
        data.installments[installment.order_id].append(installment)
    latest_ids = [items[0].id for items in data.installments.values()]
    if latest_ids:
        for schedule in db.scalars(select(InstallmentSchedule).where(InstallmentSchedule.installment_id.in_(latest_ids)).order_by(InstallmentSchedule.period_no)).all():
            data.schedules[schedule.installment_id].append(schedule)


def load_detail_batch(
    db: Session, orders: Sequence[Order], user: CurrentUser, *, for_export: bool = False,
) -> DetailBatch:
    data = DetailBatch()
    if not orders:
        return data
    ids = [order.id for order in orders]
    # 回流和导出只取明细列，主表单独给出分润规则，操作人使用导出时的同名消歧字典。
    if not for_export:
        from app.business.profit_allocation.rules.matching import rules_for_orders
        data.profit_rules = rules_for_orders(db, orders)
    events = db.scalars(select(OrderEvent).where(OrderEvent.order_id.in_(ids)).order_by(OrderEvent.occurred_on, OrderEvent.id)).all()
    consignment_ids = {order.id for order in orders if order.order_type == "DG"}
    data.receipts = commission_receipts(db, (e for e in events if e.order_id in consignment_ids))
    for event in events:
        data.events[event.order_id].append(event)

    flows: Sequence[Cashflow] = ()
    if user.has(PERM_FINANCE_READ) and user.has(PERM_FINANCE_DETAIL_READ):
        flows = _load_financial_details(db, ids, user, events, data)
    if not for_export:
        data.operator_names = _operator_names(db, chain(events, flows))
    if user.has(PERM_INSTALLMENT_READ):
        _load_installments(db, ids, data)

    refs = {ref for order in orders for ref in data.attachment_refs(order, user)}
    for group in batched(refs, 5000):
        statement = select(Attachment).where(
            Attachment.deleted_at.is_(None),
            tuple_(Attachment.entity_type, Attachment.entity_id).in_(group),
        )
        for attachment in db.scalars(statement):
            data.attachments[(attachment.entity_type, attachment.entity_id)].append(attachment)
    if user.has(PERM_AUDIT_READ):
        for audit in db.scalars(select(AuditLog).where(AuditLog.entity_type == "order", AuditLog.entity_id.in_([order.order_no for order in orders])).order_by(AuditLog.id)).all():
            data.audits[audit.entity_id].append(audit)
    return data
