"""订单利润中的返点、分期回收及回库再售非现金事实。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

from sqlalchemy import and_, select
from sqlalchemy.orm import Session

from app.core.errors import Validation
from app.core.money import to_money_or_zero
from app.domain.enums import Direction, EventType
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.deposit_rebate import RebateRecord
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.shared.rebate_links import rebate_audit_evidence

ZERO = Decimal("0.00")


def resale_cost_rows(session: Session, *, order_ids: list[int] | None, from_date: date | None, to_date: date | None):
    """回库后未重新买入即再售，按账号当前成本确认本次非现金售出成本。"""
    stmt = (select(OrderEvent.order_id, OrderEvent.event_type, OrderEvent.occurred_on, Account.cost_amount)
            .join(Order, Order.id == OrderEvent.order_id)
            .outerjoin(Account, Account.id == Order.account_id)
            .where(OrderEvent.is_posted.is_(True), OrderEvent.event_type.in_((EventType.BUY.value, EventType.SELL.value)))
            .order_by(OrderEvent.order_id, OrderEvent.id))
    if order_ids is not None:
        stmt = stmt.where(OrderEvent.order_id.in_(order_ids))
    previous: dict[int, str] = {}
    for order_id, event_type, occurred_on, cost in session.execute(stmt):
        if (event_type == EventType.SELL.value and previous.get(order_id) == EventType.SELL.value
                and (from_date is None or occurred_on >= from_date)
                and (to_date is None or occurred_on <= to_date)):
            if cost is None:
                raise Validation("再售订单缺少账号成本，无法核算利润", details={"order_id": order_id})
            amount = to_money_or_zero(cost)
            yield (int(order_id), occurred_on, ZERO, amount, amount)
        previous[order_id] = event_type


def recovery_valuation_income_rows(
    session: Session, *, order_ids: list[int] | None = None,
    from_date: date | None = None, to_date: date | None = None,
) -> list[tuple[int, date, Decimal]]:
    """原订单回收估值的非现金收入，关联条件与归期统一供详情和报表使用。"""
    if order_ids is not None and not order_ids:
        return []
    stmt = select(Installment.order_id, OrderEvent.occurred_on, OrderEvent.amount).join(
        OrderEvent, OrderEvent.source_id == Installment.inst_no,
    ).where(OrderEvent.source_type == "INSTALLMENT_RECOVERY",
            OrderEvent.event_type == EventType.BUY.value, OrderEvent.is_posted.is_(True))
    if order_ids is not None:
        stmt = stmt.where(Installment.order_id.in_(order_ids))
    if from_date is not None:
        stmt = stmt.where(OrderEvent.occurred_on >= from_date)
    if to_date is not None:
        stmt = stmt.where(OrderEvent.occurred_on <= to_date)
    return [(int(order_id), occurred_on, to_money_or_zero(amount))
            for order_id, occurred_on, amount in session.execute(stmt).all()]


def noncash_profit_flow_rows(
    session: Session,
    *,
    order_ids: list[int] | None,
    from_date: date | None,
    to_date: date | None,
) -> list[tuple[int, date, Decimal, Decimal, Decimal]]:
    """非现金事实明细：(order_id, 归期, 收入, 支出, 其中账号成本)。

    - 返点记录 = 收入，金额取返点金额 `amount`，按 `collected_on` 归期；
      与库存详情「资金明细」的返点收入行同源（前端标为「收入」）。
    - 分期回收估值 = 原订单非现金收入、新订单非现金成本，按回收入库日期归期。
    - 回库后未重新买入即再售，按账号当前成本确认非现金成本，归再售日期。

    返点登记即确认收入并生成资金流水；已有可确认的收入流水由流水口径承载，
    未有流水的返点记录在此补入。回指缺失时用创建审计核对原事件和流水；无法
    可靠判断同单返点流水是否对应时拒绝核算，避免重复计入。误登记撤销保留原
    收入并生成对应冲销；真实退回走实际 OUT 流水，不在本条补入路径里。
    利润汇总分收入、支出两类；非现金成本不生成资金流水。
    """
    rows: list[tuple[int, date, Decimal, Decimal, Decimal]] = list(resale_cost_rows(
        session, order_ids=order_ids, from_date=from_date, to_date=to_date,
    ))

    action_model_stmt = select(RebateRecord.rebate_no, RebateRecord.source_order_id, RebateRecord.amount,
                               OrderEvent.amount, Cashflow.amount, Cashflow.direction, Cashflow.category,
                               Cashflow.order_id).join(OrderEvent, and_(
        OrderEvent.order_id == RebateRecord.source_order_id, OrderEvent.source_id == RebateRecord.rebate_no,
        OrderEvent.event_type == EventType.REBATE.value, OrderEvent.source_type == "REBATE",
        OrderEvent.is_posted.is_(True),
    )).join(Cashflow, and_(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == OrderEvent.event_no,
    ))
    if order_ids is not None:
        action_model_stmt = action_model_stmt.where(RebateRecord.source_order_id.in_(order_ids))
    if from_date is not None:
        action_model_stmt = action_model_stmt.where(RebateRecord.collected_on >= from_date)
    if to_date is not None:
        action_model_stmt = action_model_stmt.where(RebateRecord.collected_on <= to_date)
    represented_rebates = set()
    for number, order_id, amount, event_amount, flow_amount, direction, category, flow_order_id in session.execute(action_model_stmt):
        key = (number, order_id)
        if (key in represented_rebates or amount != event_amount or amount != flow_amount
                or direction != Direction.IN.value or category != "REBATE" or flow_order_id != order_id):
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": [number]})
        represented_rebates.add(key)
    rebate_stmt = select(
        RebateRecord.rebate_no,
        RebateRecord.source_order_id,
        RebateRecord.collected_on,
        RebateRecord.amount,
    )
    if order_ids is not None:
        rebate_stmt = rebate_stmt.where(RebateRecord.source_order_id.in_(order_ids))
    if from_date is not None:
        rebate_stmt = rebate_stmt.where(RebateRecord.collected_on >= from_date)
    if to_date is not None:
        rebate_stmt = rebate_stmt.where(RebateRecord.collected_on <= to_date)
    rebates = session.execute(rebate_stmt).all()
    missing_links = {number: int(order_id) for number, order_id, _occurred_on, _amount in rebates
                     if (number, order_id) not in represented_rebates}
    evidence = rebate_audit_evidence(session, missing_links)
    audited_links = evidence.verified
    for rebate_no, _order_id, _occurred_on, amount in rebates:
        pair = audited_links.get(rebate_no)
        if pair is not None and (pair[0].amount != amount or pair[1].amount != amount):
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": [rebate_no]})
    unproven = {number: order_id for number, order_id in missing_links.items() if number not in audited_links}
    if unproven:
        invalid_audit_links = set(unproven) & evidence.with_existing_flow
        if invalid_audit_links:
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": sorted(invalid_audit_links)[:10]})
        uncertain_orders = set(unproven.values())
        confirmed_rows = session.execute(select(Cashflow.id, RebateRecord.rebate_no).join(OrderEvent, and_(
            Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == OrderEvent.event_no,
            Cashflow.order_id == OrderEvent.order_id, OrderEvent.event_type == "REBATE",
            OrderEvent.source_type == "REBATE", OrderEvent.is_posted.is_(True),
        )).join(RebateRecord, and_(RebateRecord.rebate_no == OrderEvent.source_id,
                                  RebateRecord.source_order_id == OrderEvent.order_id)).where(
            Cashflow.order_id.in_(uncertain_orders), Cashflow.direction == Direction.IN.value,
            Cashflow.category == "REBATE",
        )).all()
        confirmed_flow_ids = {flow_id for flow_id, _ in confirmed_rows}
        confirmed_flow_ids.update(flow.id for _event, flow in audited_links.values())
        confirmed_numbers = {number for _, number in confirmed_rows}
        all_rebates = dict(session.execute(select(RebateRecord.rebate_no, RebateRecord.source_order_id).where(
            RebateRecord.source_order_id.in_(uncertain_orders))).all())
        remaining = {number: order_id for number, order_id in all_rebates.items()
                     if number not in missing_links and number not in confirmed_numbers}
        confirmed_flow_ids.update(flow.id for _event, flow in rebate_audit_evidence(session, remaining).verified.values())
        possible_flow_orders = {order_id for flow_id, order_id in session.execute(select(Cashflow.id, Cashflow.order_id).where(
            Cashflow.order_id.in_(uncertain_orders), Cashflow.direction == Direction.IN.value,
            Cashflow.category == "REBATE",
        )).all() if flow_id not in confirmed_flow_ids}
        ambiguous = [number for number, order_id in unproven.items() if order_id in possible_flow_orders]
        if ambiguous:
            raise Validation("返点关联异常，无法可靠核算订单利润，请先核对返点事件和流水", details={"rebate_nos": ambiguous[:10]})
    for rebate_no, order_id, occurred_on, amount in rebates:
        if (rebate_no, order_id) in represented_rebates or rebate_no in audited_links:
            continue
        rows.append((int(order_id), occurred_on, to_money_or_zero(amount), ZERO, ZERO))

    # 回收估值不是付款，按入库日期计入成本及利润，但不生成资金流水。
    recovery_stmt = select(OrderEvent.order_id, OrderEvent.occurred_on, OrderEvent.amount).where(
        OrderEvent.source_type == "INSTALLMENT_RECOVERY",
        OrderEvent.event_type == EventType.BUY.value,
        OrderEvent.is_posted.is_(True),
    )
    if order_ids is not None:
        recovery_stmt = recovery_stmt.where(OrderEvent.order_id.in_(order_ids))
    if from_date is not None:
        recovery_stmt = recovery_stmt.where(OrderEvent.occurred_on >= from_date)
    if to_date is not None:
        recovery_stmt = recovery_stmt.where(OrderEvent.occurred_on <= to_date)
    for order_id, occurred_on, amount in session.execute(recovery_stmt).all():
        cost = to_money_or_zero(amount)
        rows.append((int(order_id), occurred_on, ZERO, cost, cost))

    for order_id, occurred_on, amount in recovery_valuation_income_rows(
        session, order_ids=order_ids, from_date=from_date, to_date=to_date,
    ):
        rows.append((order_id, occurred_on, amount, ZERO, ZERO))

    return rows


