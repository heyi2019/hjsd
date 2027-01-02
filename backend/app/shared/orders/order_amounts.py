"""订单金额口径：事件口径的成交额 / 本金，以及资金明细口径的利润。

为什么单独成模块：
- 报表（app/operations/）与规则派生（分期服务费基数）必须
  用同一套口径，否则「报表说成交额 1000，返点按 900 计提」这类不一致会查不出来。
- 该口径是订单域事实，不属于报表，下沉到 orders 域避免反向依赖。

口径（勿凭直觉改）：
- GROSS / PRINCIPAL：已过账事件口径，SELL=成交额、BUY=本金占用；成本统一取资金明细；
  CANCEL 仅在其显式 offset 某事件时才做会计冲销；裸取消只改流程状态。
- PROFIT（2026-11-05 用户裁决）：该订单**收入大类 − 支出大类**，可正、可负、可为 0。
  **只有收入、支出两个大类**；业务名词都是大类下的子类型，地位平等、同类同规则：
  · 收入大类：售出价（SELL）、返点、其他一切流入及回收估值。
  · 支出大类：提号价 / 回收价（BUY）、其他费用、非现金回收成本。
  子类型只在报表里作「其中项」展示（如「其中返点」「其中账号成本」），不是独立的钱，
  绝不再加回净利。
  返点随实际收入流水核算。非现金收支仅包含分期回收估值及成本。
  未收分期款未计入收入，坏账仅作应收记录，不再重复扣减利润。
- 返点登记即收入确认；退回走真实 OUT 支出流水，不改写已确认收入。
"""

from __future__ import annotations

from collections.abc import Iterable
from datetime import date
from decimal import Decimal

from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.orm import Session, aliased

from app.core.security import CurrentUser, PERM_DEPOSIT_UPDATE, PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST
from app.core.money import to_money, to_money_or_zero
from app.domain.cashflow_attributes import COST_ATTRIBUTES_BY_ORDER_TYPE
from app.domain.enums import (
    AccountingAttribute,
    CashflowSourceType,
    Direction,
    EventType,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.cashflow_totals import OrderCashflowTotal
from app.shared.cashflow_totals import totals_ready
from app.shared.orders.order_filters import order_id_target
from app.shared.orders.order_noncash import noncash_totals_by_order, rebate_exists_for_target, recovery_exists_for_target
from app.shared.orders.rebate_postings import validate_rebate_postings

ZERO = Decimal("0.00")


def is_initial_order_cost(order: Order, flow: Cashflow) -> bool:
    """仅建单直接费用计入账号成本，排除事件、押金及其他来源。"""
    return (flow.order_id == order.id and flow.source_type == "ORDER" and flow.source_id == order.order_no
            and flow.direction == "OUT" and order.order_type in COST_ATTRIBUTES_BY_ORDER_TYPE
            and flow.accounting_attribute == COST_ATTRIBUTES_BY_ORDER_TYPE[order.order_type])


def can_correct_linked_amount(flow: Cashflow, user: CurrentUser) -> bool:
    """详情只提供金额更正，保存时另行核验来源、原值及可用额度。"""
    if flow.source_type in {"INSTALLMENT", "ORDER_EVENT"} and not user.can_change_action(flow.category, source=flow.source_type):
        return False
    if not flow.source_id or flow.deleted_at or flow.ledger_type != "BUSINESS":
        return False
    if flow.source_type == "DEPOSIT":
        return (user.has(PERM_DEPOSIT_UPDATE) and flow.accounting_attribute == "DEPOSIT"
                and (flow.category, flow.direction) in {("DEPOSIT_HOLD", "OUT"), ("DEPOSIT_RELEASE", "IN")})
    if flow.source_type == "INSTALLMENT":
        return (user.has_any((PERM_ORDER_EVENT_POST, PERM_FINANCE_ORDER_EVENT_POST))
                and (flow.category, flow.direction) in {("INSTALLMENT_PAYMENT", "IN"), ("REFUND", "OUT")})
    return flow.source_type == "ORDER_EVENT" and flow.category == "CANCEL" and user.has(PERM_ORDER_EVENT_POST)


def _is_deposit_flow(flow):
    return or_(
        flow.source_type.is_not_distinct_from(CashflowSourceType.DEPOSIT.value),
        flow.accounting_attribute.is_not_distinct_from(AccountingAttribute.DEPOSIT.value),
    )


def non_deposit_cashflow_filter():
    """在途成本和分期占用排除押金及其历史冲销。订单利润仍按实际收支计算。"""
    # 冲销行的来源和属性均为 REVERSAL，只在此分支查原流水。缺原凭证时仍计入。
    original = aliased(Cashflow)
    reversed_deposit = case((
        Cashflow.source_type == CashflowSourceType.REVERSAL.value,
        select(_is_deposit_flow(original)).where(original.flow_no == Cashflow.source_id).scalar_subquery(),
    ), else_=False)
    return and_(~_is_deposit_flow(Cashflow), reversed_deposit.is_not(True))


def business_cashflow_filter():
    """业务现金流口径：排除「押金损失重分类流水」后的保留条件。

    押金线只有**一套逻辑：净额 = 收入 − 支出，为正即利润、为负即损失（损失 = −利润）**。
    真实现金流只有交押金（OUT / DEPOSIT_HOLD）与退回（IN / DEPOSIT_RELEASE|CANCEL）；
    损失不是独立的一笔钱、更不是第二次现金流出，它就是这条线净额为负的结果。
    缴 1000、退 700 ⇒ 净额 −300 ⇒ 损失 300；若把损失再记一笔 OUT，净额会被重复减成
    −600。故资金中心 / 订单利润 / 经营损益聚合**只排除把损失错记成第二次流出的那笔
    DEPOSIT+OUT+非HOLD**，正的利润与负的损失都落在同一个净额公式里。

    正向写法规避 SQL 三值逻辑陷阱：放行「非 DEPOSIT 属性（含 NULL）」与
    「DEPOSIT 且（IN 或 category=DEPOSIT_HOLD）」；仅排除 DEPOSIT + OUT + 其他 category
    的损失流水。若写成 NOT(DEPOSIT AND OUT AND ...)，属性为 NULL 的普通流水会因
    NOT(NULL)=NULL 被 WHERE 误删——故坚持正向条件。
    """
    return or_(
        Cashflow.accounting_attribute != AccountingAttribute.DEPOSIT.value,
        Cashflow.accounting_attribute.is_(None),
        and_(
            Cashflow.accounting_attribute == AccountingAttribute.DEPOSIT.value,
            or_(
                Cashflow.direction == Direction.IN.value,
                Cashflow.category == "DEPOSIT_HOLD",
            ),
        ),
    )


def is_deposit_loss_flow(
    *, accounting_attribute: str | None, direction: str, category: str | None
) -> bool:
    """单行版押金损失判定，与 :func:`business_cashflow_filter` 同源。

    SQL 聚合用 `business_cashflow_filter` 在 WHERE 排除损失流水；而库存详情
    `execution_detail` 的财务汇总在 Python 层遍历已查出的流水对象（且明细列表仍需
    展示损失流水作台账），用本函数在同一处判定「该笔是否为押金损失重分类流水」。
    判定与 SQL 谓词的排除项严格镜像：DEPOSIT + OUT + 非 DEPOSIT_HOLD。
    """
    return (
        accounting_attribute == AccountingAttribute.DEPOSIT.value
        and direction == Direction.OUT.value
        and category != "DEPOSIT_HOLD"
    )


def event_contribution(
    event: OrderEvent, event_types: dict[int, str]
) -> tuple[Decimal, Decimal]:
    """返回单个事件的 (income, event_cost)。

    注意：本函数不判断 is_posted，由调用方过滤（与既有行为保持一致）。
    """
    amount = to_money_or_zero(event.amount)
    if event.event_type == EventType.SELL.value:
        return amount, ZERO
    if event.event_type == EventType.BUY.value:
        return ZERO, amount
    if event.event_type == EventType.CANCEL.value and event.offset_event_id is not None:
        offset_type = event_types.get(event.offset_event_id)
        if offset_type == EventType.SELL.value:
            return -amount, ZERO
        if offset_type == EventType.BUY.value:
            return ZERO, -amount
    return ZERO, ZERO


def event_totals(
    events: list[OrderEvent], *, from_date: date | None = None, to_date: date | None = None
) -> tuple[Decimal, Decimal]:
    """汇总一批事件的 (income, event_cost)。"""
    event_types = {event.id: event.event_type for event in events}
    income = ZERO
    event_cost = ZERO
    for event in events:
        if not event.is_posted:
            continue
        if from_date and event.occurred_on < from_date:
            continue
        if to_date and event.occurred_on > to_date:
            continue
        event_income, event_amount = event_contribution(event, event_types)
        income += event_income
        event_cost += event_amount
    return income, event_cost


def _resolved_ids(order_ids: Iterable[int] | None) -> list[int] | None:
    if order_ids is None or isinstance(order_ids, list):
        return order_ids
    return list(order_ids)


def order_profit_flow_by_order(
    session: Session,
    *,
    order_ids: Iterable[int] | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    rebate_totals: dict[int, Decimal] | None = None,
) -> dict[int, tuple[Decimal, Decimal]]:
    """按订单汇总非现金收入和支出：`{order_id: (收入, 支出)}`。"""
    ids = _resolved_ids(order_ids)
    totals = noncash_totals_by_order(session, order_ids=ids, from_date=from_date, to_date=to_date, rebate_totals=rebate_totals)
    return {key: (value.recovery_income, value.recovery_cost) for key, value in totals.items()}


def posted_cashflow_query():
    """逐单现金收支，供按编号和按期间聚合共用。"""
    income_case = case(
        (Cashflow.direction == Direction.IN.value, Cashflow.amount), else_=0
    )
    expense_case = case(
        (Cashflow.direction == Direction.OUT.value, Cashflow.amount), else_=0
    )
    account_cost_case = case(
        (and_(Cashflow.direction == Direction.OUT.value, Cashflow.category == "BUY"),
         Cashflow.amount),
        else_=0,
    )
    return (
        select(
            Cashflow.order_id,
            func.coalesce(func.sum(income_case), 0).label("income"),
            func.coalesce(func.sum(expense_case), 0).label("expense"),
            func.coalesce(func.sum(account_cost_case), 0),
        )
        .where(Cashflow.order_id.is_not(None), Cashflow.deleted_at.is_(None), business_cashflow_filter())
        .group_by(Cashflow.order_id)
    )


def posted_cashflow_source(session, *, whole_orders=True):
    """流水日期过滤或少量订单直接走明细索引。整单聚合保留原分组键与字段顺序。"""
    if whole_orders and totals_ready(session):
        total = OrderCashflowTotal
        stmt = (select(total.order_id, func.sum(total.income).label("income"),
                       func.sum(total.expense).label("expense"), func.sum(total.cost))
                .where(total.entries > 0).group_by(total.order_id))
        return stmt, total.order_id
    return posted_cashflow_query(), Cashflow.order_id


def cashflow_buckets_by_order(
    session: Session,
    *,
    order_ids: Iterable[int] | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    rebate_totals: dict[int, Decimal] | None = None,
) -> dict[int, tuple[Decimal, Decimal, Decimal]]:
    """按订单汇总三大现金流桶：`{order_id: (所有收入, 所有支出, 其中账号成本)}`。

    这是分润基数（``order_cashflow_profit_by_order``）与报表取数
    （``operations._shared.cashflow_totals_by_order``）共用的**唯一聚合原语**——
    两者从同一个 bucket 投影，杜绝「利润说 100、报表说 90」的口径漂移（PROFIT-02 /
    REPORT-01 铁律）。收入含流水 IN 及回收估值；支出含流水 OUT、非现金回收成本；
    其中账号成本 = category=BUY 的 OUT 流水 + 非现金回收成本（仅展示，不重复参与净额）。
    押金损失重分类流水由 ``business_cashflow_filter`` 排除；冲销是反向流水自然计入。
    """
    ids = _resolved_ids(order_ids)
    if ids is not None and not ids:
        return {}
    stmt, order_column = posted_cashflow_source(
        session, whole_orders=from_date is None and to_date is None and (ids is None or len(ids) >= 32),
    )
    if ids is not None:
        # 四处使用同一绑定对象，驱动只需编码一次整批订单编号。
        target = order_id_target(ids)
        stmt = stmt.where(order_column == target).add_columns(
            rebate_exists_for_target(target).label("has_rebate"),
            recovery_exists_for_target(target).label("has_recovery"),
        )
    if from_date is not None:
        stmt = stmt.where(Cashflow.occurred_on >= from_date)
    if to_date is not None:
        stmt = stmt.where(Cashflow.occurred_on <= to_date)
    # 即使某单没有流水，也检查整批的非现金来源。
    buckets = {}
    has_rebate = has_recovery = True
    for row in session.execute(stmt):
        buckets[row[0]] = (row[1], row[2], row[3])
        if ids is not None:
            has_rebate, has_recovery = row[4], row[5]
    if not has_recovery:
        if has_rebate:
            validate_rebate_postings(session, ids, from_date, to_date, rebate_totals=rebate_totals)
        return buckets
    for order_id, (noncash_income, recovery_cost) in order_profit_flow_by_order(
        session, order_ids=ids, from_date=from_date, to_date=to_date, rebate_totals=rebate_totals,
    ).items():
        income, expense, cost = buckets.get(order_id, (ZERO, ZERO, ZERO))
        buckets[order_id] = income + noncash_income, expense + recovery_cost, cost + recovery_cost
    return buckets


def order_cashflow_profit_by_order(
    session: Session,
    *,
    order_ids: Iterable[int] | None = None,
) -> dict[int, Decimal]:
    """按订单批量汇总现金流利润，供列表与报表复用。

    收入 = 资金流水 IN + 原订单回收估值；
    支出 = 资金流水 OUT + 分期回收的非现金库存成本。
    与 :func:`order_cashflow_profit` 使用同一口径，避免订单列表逐行回查或复制利润公式。
    """
    # 与报表取数共用唯一聚合原语，从同一个 bucket 投影净额（PROFIT-02 铁律）。
    # 本函数不按日期过滤（历史契约），故不传 from_date/to_date。
    return {
        order_id: to_money(income - expense)
        for order_id, (income, expense, _account_cost) in cashflow_buckets_by_order(
            session, order_ids=order_ids
        ).items()
    }


def order_cashflow_profit(session: Session, order_id: int) -> Decimal:
    """订单利润：所有收入 − 所有支出（可正、可负、可为 0）。

    收入 = 资金流水 IN + 原订单回收估值；
    支出 = 资金流水 OUT + 分期回收的非现金库存成本。
    不过滤审核状态；冲销流水本身是反向流水，自然被计入。
    """
    return order_cashflow_profit_by_order(session, order_ids=[order_id]).get(order_id, ZERO)


def order_amounts(session: Session, order_id: int) -> dict[str, Decimal]:
    """按订单取口径金额：成交额 / 本金 / 利润。

    - GROSS：卖出收入合计（成交额，事件口径）
    - PRINCIPAL：买入成本合计（本金占用，事件口径）
    - PROFIT：该订单所有收入 − 所有支出（可负、可 0）
    """
    events = list(
        session.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)).all()
    )
    income, cost = event_totals(events)
    return {
        "GROSS": income,
        "PRINCIPAL": cost,
        "PROFIT": order_cashflow_profit(session, order_id),
    }
