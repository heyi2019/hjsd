"""订单利润中的返点及分期回收非现金事实。"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from decimal import Decimal

from sqlalchemy import and_, join, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.domain.enums import Direction, EventType
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.rebate_links import rebate_audit_evidence

ZERO = Decimal("0.00")


@dataclass(slots=True)
class NoncashTotals:
    """同一订单的非现金收支。回收估值只计入原单，回收成本只计入新单。"""
    rebate_income: Decimal = ZERO
    recovery_income: Decimal = ZERO
    recovery_cost: Decimal = ZERO

    @property
    def income(self) -> Decimal:
        return self.rebate_income + self.recovery_income


def _unposted_rebates(
    session: Session, order_ids: list[int] | None, from_date: date | None, to_date: date | None,
) -> list[tuple[int, Decimal]]:
    """仅补入未进流水的返点。回指缺失时仍须核对审计和同单其他月份的流水。"""
    # 事件和流水先内连接，再与返点左连接。没有流水的事件不能把同一笔返点扩成多行。
    posted = join(OrderEvent, Cashflow, and_(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == OrderEvent.event_no,
    ))
    stmt = select(
        RebateRecord.rebate_no, RebateRecord.source_order_id, RebateRecord.amount,
        OrderEvent.amount, Cashflow.id, Cashflow.amount, Cashflow.direction, Cashflow.category, Cashflow.order_id,
    ).select_from(RebateRecord).outerjoin(posted, and_(
        OrderEvent.order_id == RebateRecord.source_order_id, OrderEvent.source_id == RebateRecord.rebate_no,
        OrderEvent.event_type == EventType.REBATE.value, OrderEvent.source_type == "REBATE",
        OrderEvent.is_posted.is_(True),
    ))
    if order_ids is not None:
        stmt = stmt.where(order_id_in(RebateRecord.source_order_id, order_ids))
    if from_date is not None:
        stmt = stmt.where(RebateRecord.collected_on >= from_date)
    if to_date is not None:
        stmt = stmt.where(RebateRecord.collected_on <= to_date)
    posted_flows: dict[str, int] = {}
    missing: dict[str, tuple[int, Decimal]] = {}
    for number, order_id, amount, event_amount, flow_id, flow_amount, direction, category, flow_order_id in session.execute(stmt):
        if flow_id is None:
            missing[number] = order_id, amount
            continue
        if (number in posted_flows or amount != event_amount or amount != flow_amount
                or direction != Direction.IN.value or category != "REBATE" or flow_order_id != order_id):
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": [number]})
        posted_flows[number] = flow_id
    if not missing:
        return []
    missing_links = {number: order_id for number, (order_id, _) in missing.items()}
    evidence = rebate_audit_evidence(session, missing_links)
    audited_links = evidence.verified
    for rebate_no, (_, amount) in missing.items():
        pair = audited_links.get(rebate_no)
        if pair is not None and (pair[0].amount != amount or pair[1].amount != amount):
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": [rebate_no]})
    unproven = {number: order_id for number, order_id in missing_links.items() if number not in audited_links}
    if unproven:
        invalid_audit_links = set(unproven) & evidence.with_existing_flow
        if invalid_audit_links:
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": sorted(invalid_audit_links)[:10]})
        uncertain_orders = set(unproven.values())
        confirmed_flow_ids = set(posted_flows.values())
        confirmed_flow_ids.update(flow.id for _event, flow in audited_links.values())
        if from_date is not None or to_date is not None:
            # 按期读取时，其他期间已入账的返点不能被误判为本期的无主流水。
            confirmed_flow_ids.update(_all_period_rebate_flow_ids(session, uncertain_orders, missing_links))
        possible_flow_orders = {order_id for flow_id, order_id in session.execute(select(Cashflow.id, Cashflow.order_id).where(
            order_id_in(Cashflow.order_id, uncertain_orders), Cashflow.direction == Direction.IN.value,
            Cashflow.category == "REBATE",
        )).all() if flow_id not in confirmed_flow_ids}
        ambiguous = [number for number, order_id in unproven.items() if order_id in possible_flow_orders]
        if ambiguous:
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": ambiguous[:10]})
    return [missing[number] for number in unproven]


def _all_period_rebate_flow_ids(
    session: Session, uncertain_orders: set[int], missing_links: dict[str, int],
) -> set[int]:
    """补查同单跨期凭证，已经核过创建审计的返点不重复核验。"""
    confirmed_rows = session.execute(select(Cashflow.id, RebateRecord.rebate_no).join(OrderEvent, and_(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == OrderEvent.event_no,
        Cashflow.order_id == OrderEvent.order_id, OrderEvent.event_type == "REBATE",
        OrderEvent.source_type == "REBATE", OrderEvent.is_posted.is_(True),
    )).join(RebateRecord, and_(RebateRecord.rebate_no == OrderEvent.source_id,
                              RebateRecord.source_order_id == OrderEvent.order_id)).where(
        order_id_in(Cashflow.order_id, uncertain_orders), Cashflow.direction == Direction.IN.value,
        Cashflow.category == "REBATE",
    )).all()
    confirmed_flow_ids = {flow_id for flow_id, _ in confirmed_rows}
    confirmed_numbers = {number for _, number in confirmed_rows}
    all_rebates = dict(session.execute(select(RebateRecord.rebate_no, RebateRecord.source_order_id).where(
        order_id_in(RebateRecord.source_order_id, uncertain_orders))).all())
    remaining = {number: order_id for number, order_id in all_rebates.items()
                 if number not in missing_links and number not in confirmed_numbers}
    confirmed_flow_ids.update(flow.id for _event, flow in rebate_audit_evidence(session, remaining).verified.values())
    return confirmed_flow_ids


def _recovery_events():
    return select(OrderEvent.order_id.label("new_id"), Installment.order_id.label("original_id"), OrderEvent.amount).outerjoin(
        Installment, Installment.inst_no == OrderEvent.source_id,
    ).where(OrderEvent.source_type == "INSTALLMENT_RECOVERY",
            OrderEvent.event_type == EventType.BUY.value, OrderEvent.is_posted.is_(True))


def may_have_noncash(order_ids: list[int]):
    """整批只探测一次非现金来源。历史合约和未过账来源也交给完整核验。"""
    return (
        select(RebateRecord.id).where(order_id_in(RebateRecord.source_order_id, order_ids)).exists()
        | select(Installment.id).where(order_id_in(Installment.order_id, order_ids)).exists()
        | select(OrderEvent.id).where(
            order_id_in(OrderEvent.order_id, order_ids), OrderEvent.source_type == "INSTALLMENT_RECOVERY",
        ).exists()
    )


def noncash_candidate_ids():
    """需要核对返点证据或分期回收的订单，涵盖回收两端。"""
    recovery = _recovery_events().cte()
    return select(RebateRecord.source_order_id).union_all(
        select(recovery.c.new_id), select(recovery.c.original_id),
    )


def noncash_totals_by_order(
    session: Session, *, order_ids: list[int] | None = None,
    from_date: date | None = None, to_date: date | None = None,
) -> dict[int, NoncashTotals]:
    """返点按登记日归期，回收两端按同一入库日归期，分别限制订单范围。"""
    if order_ids is not None and not order_ids:
        return {}
    totals: dict[int, NoncashTotals] = defaultdict(NoncashTotals)
    for order_id, amount in _unposted_rebates(session, order_ids, from_date, to_date):
        totals[order_id].rebate_income += amount

    # 合约编号唯一。即使历史合约缺失，新单仍按已入账回收事件计入成本。
    stmt = _recovery_events()
    if order_ids is not None:
        stmt = stmt.where(order_id_in(OrderEvent.order_id, order_ids, also=Installment.order_id))
    if from_date is not None:
        stmt = stmt.where(OrderEvent.occurred_on >= from_date)
    if to_date is not None:
        stmt = stmt.where(OrderEvent.occurred_on <= to_date)
    scope = None
    for new_id, original_id, amount in session.execute(stmt):
        if order_ids is not None and scope is None:
            scope = set(order_ids)
        if scope is None or new_id in scope:
            totals[new_id].recovery_cost += amount
        if original_id is not None and (scope is None or original_id in scope):
            totals[original_id].recovery_income += amount
    return dict(totals)
