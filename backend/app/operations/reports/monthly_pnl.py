"""月度经营损益。

订单贡献口径：订单收入 / 成本按各订单
「所有收入 − 所有支出」取数，与订单利润明细、业务级损益、分润基数同源。
资金走向只有收入 / 支出两种：返点记录是收入，未收款坏账不重复计入支出。返点收益列是「其中返点」的展示项，
已含在订单收入里，不重复加进经营利润；该列独立聚合 RebateRecord，
与利润明细同源。
运营费用仍是期间调整项，独立成列。
"""

from __future__ import annotations

from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Any
from app.core.security import CurrentUser
from sqlalchemy import (
    and_,
    or_,
    select,
)
from sqlalchemy.orm import Session
from app.domain.enums import (
    AccountingAttribute,
    CashflowLedgerType,
    CashflowSourceType,
    Direction,
)
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.order import Order
from app.shared.order_profit_recognition import recognized_profit_date_expression
from app.finance.cashflow.reads.studio import studio_totals_by_date

from app.core.money import to_money_or_zero
from .rebate_totals import active_rebate_totals_by_order
from .._shared import (
    ZERO,
    _apply_order_scope,
    cashflow_totals_by_order,
    profit_report_filters,
    _month_key,
    _sum_report_field,
    _validate_date_range,
    _visible_pool_ids,
)

def monthly_pnl_report(
    session: Session, *, from_date: date | None = None, to_date: date | None = None,
    user: CurrentUser | None = None, group_by_day: bool = False, owner_ids: set[int] | None = None,
) -> dict[str, Any]:
    """月度经营损益：订单收支按资金明细，期间费用/返点单列。"""
    _validate_date_range(from_date, to_date)
    bucket_key = (lambda value: value.isoformat()) if group_by_day else _month_key
    revenue: dict[str, Decimal] = defaultdict(lambda: ZERO)
    cost: dict[str, Decimal] = defaultdict(lambda: ZERO)

    # 按利润核算日期选单和归月；订单全部收入、支出和非现金成本与利润明细同源。
    sale_date = recognized_profit_date_expression()
    orders_stmt = _apply_order_scope(
        select(Order.id, sale_date.label("sale_date")).where(*profit_report_filters(sale_date, from_date, to_date)), user, session,
    )
    if owner_ids is not None:
        orders_stmt = orders_stmt.where(Order.owner_id.in_(owner_ids))
    sale_dates = {order_id: sold_on for order_id, sold_on in session.execute(orders_stmt)}
    totals = cashflow_totals_by_order(session, order_ids=sale_dates)
    for order_id, (income, expense, _account_cost) in totals.items():
        month = bucket_key(sale_dates[order_id])
        revenue[month] += income
        cost[month] += expense

    # 返点是收入其中项；单列按订单核算月份汇总，不再次计入经营利润。
    rebate_income: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for order_id, amount in active_rebate_totals_by_order(session, sale_dates).items():
        rebate_income[bucket_key(sale_dates[order_id])] += amount

    # 押金损失是已占用押金的重分类，不是第二笔经营支出；无论费用分类如何，
    # 都不能作为独立运营费用重复计入。
    op_stmt = select(Cashflow).where(
        Cashflow.ledger_type != CashflowLedgerType.STUDIO.value,
        Cashflow.source_type.notin_((
            CashflowSourceType.ORDER_EVENT.value,
            CashflowSourceType.DEPOSIT.value,
        )),
        # 挂订单的支出归该单「支出大类」（成本），不再重复进期间运营费用。
        Cashflow.order_id.is_(None),
        or_(
            Cashflow.accounting_attribute == "OPERATING_EXPENSE",
            Cashflow.accounting_attribute == "REVERSAL",
            Cashflow.category == "OPERATING_COST",
        ),
    )
    if owner_ids is not None:
        op_stmt = op_stmt.where(False)
    pool_ids = _visible_pool_ids(user)
    if pool_ids is not None:
        op_stmt = op_stmt.where(Cashflow.pool_id.in_(pool_ids))
    if from_date is not None:
        op_stmt = op_stmt.where(Cashflow.occurred_on >= from_date)
    if to_date is not None:
        op_stmt = op_stmt.where(Cashflow.occurred_on <= to_date)
    op_rows = session.scalars(op_stmt).all()
    reversal_nos = {
        flow.source_id
        for flow in op_rows
        if flow.source_type == CashflowSourceType.REVERSAL.value and flow.source_id
    }
    original_flows = {
        flow.flow_no: flow
        for flow in session.scalars(select(Cashflow).where(Cashflow.flow_no.in_(reversal_nos))).all()
    } if reversal_nos else {}
    operating: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for flow in op_rows:
        occurred_on = flow.occurred_on
        amount = to_money_or_zero(flow.amount)
        if flow.source_type == CashflowSourceType.REVERSAL.value:
            # 冲销流水先按「被冲销的原流水」归类，不能看冲销流水自身的方向：
            # 冲销经营收入会生成 OUT，按自身方向判断会被误记成运营费用。
            # 只有原流水确属运营费用（核算属性 / 类别），才冲减运营费用列。
            original = original_flows.get(flow.source_id)
            if original is not None and (
                original.accounting_attribute == AccountingAttribute.OPERATING_EXPENSE.value
                or original.category == "OPERATING_COST"
            ):
                operating[bucket_key(occurred_on)] -= amount
        elif (
            flow.direction == Direction.OUT.value
            and flow.source_type != CashflowSourceType.TRANSFER.value
        ):
            operating[bucket_key(occurred_on)] += amount

    studio_income: dict[str, Decimal] = defaultdict(lambda: ZERO)
    studio_totals = {} if owner_ids is not None else studio_totals_by_date(
        session, occurred_from=from_date, occurred_to=to_date, user=user,
    )
    for occurred_on, (income, expense) in studio_totals.items():
        studio_income[bucket_key(occurred_on)] += income
        operating[bucket_key(occurred_on)] += expense

    # 当期净利润：已售订单按售出月归期，其他收支按实际发生月；押金和内部划转排除。
    net_profit: dict[str, Decimal] = defaultdict(lambda: ZERO)
    recognized_income: dict[str, Decimal] = defaultdict(lambda: ZERO)
    recognized_expense: dict[str, Decimal] = defaultdict(lambda: ZERO)
    for order_id, (income, expense, _account_cost) in totals.items():
        month = bucket_key(sale_dates[order_id])
        net_profit[month] += income - expense
        recognized_income[month] += income
        recognized_expense[month] += expense

    excluded = (CashflowSourceType.DEPOSIT.value, CashflowSourceType.TRANSFER.value)
    unlinked_filters = [Cashflow.order_id.is_(None)]
    if from_date is not None:
        unlinked_filters.append(Cashflow.occurred_on >= from_date)
    if to_date is not None:
        unlinked_filters.append(Cashflow.occurred_on <= to_date)
    all_flows = session.scalars(select(Cashflow).where(
        or_(Cashflow.order_id.in_(sale_dates), and_(*unlinked_filters)),
        Cashflow.deleted_at.is_(None),
    )).all()
    reversal_ids = {flow.source_id for flow in all_flows
                    if flow.source_type == CashflowSourceType.REVERSAL.value and flow.source_id}
    originals = {flow.flow_no: flow for flow in session.scalars(
        select(Cashflow).where(Cashflow.flow_no.in_(reversal_ids))
    )} if reversal_ids else {}
    for flow in all_flows:
        original = originals.get(flow.source_id) if flow.source_type == CashflowSourceType.REVERSAL.value else None
        effective = original or flow
        is_excluded = (effective.source_type in excluded or
                       effective.accounting_attribute in (AccountingAttribute.DEPOSIT.value, AccountingAttribute.INTERNAL_TRANSFER.value))
        signed = to_money_or_zero(flow.amount) * (1 if flow.direction == Direction.IN.value else -1)
        if flow.order_id is not None:
            # 订单总额已经含押金占用/退回，只需把这部分从净利润中移除。
            if is_excluded and (flow.accounting_attribute != AccountingAttribute.DEPOSIT.value
                                or flow.direction == Direction.IN.value or flow.category == "DEPOSIT_HOLD"):
                month = bucket_key(sale_dates[flow.order_id])
                net_profit[month] -= signed
                if flow.direction == Direction.IN.value:
                    recognized_income[month] -= to_money_or_zero(flow.amount)
                else:
                    recognized_expense[month] -= to_money_or_zero(flow.amount)
        elif not is_excluded:
            if owner_ids is not None:
                continue
            if pool_ids is not None and flow.pool_id not in pool_ids:
                continue
            if from_date is not None and flow.occurred_on < from_date:
                continue
            if to_date is not None and flow.occurred_on > to_date:
                continue
            month = bucket_key(flow.occurred_on)
            net_profit[month] += signed
            if flow.direction == Direction.IN.value:
                recognized_income[month] += to_money_or_zero(flow.amount)
            else:
                recognized_expense[month] += to_money_or_zero(flow.amount)

    for bucket in (revenue, cost, operating, rebate_income, studio_income):
        for month in list(bucket):
            if bucket[month] == ZERO:
                del bucket[month]
    months = sorted(set(revenue) | set(cost) | set(operating) | set(rebate_income) | set(studio_income) | set(net_profit))
    items = []
    for month in months:
        income = revenue[month]
        month_cost = cost[month]
        op = operating[month]
        rebate = rebate_income[month]
        items.append(
            {
                "month": month,
                "net_profit": net_profit[month],
                "recognized_income": recognized_income[month],
                "recognized_expense": recognized_expense[month],
                "sales_income": income,
                "studio_other_income": studio_income[month],
                "cost": month_cost,
                "operating_expense": op,
                # 返点收入已计入 sales_income，此处只作其中项展示，不重复加回利润。
                "rebate_income": rebate,
                "operating_profit": income + studio_income[month] - month_cost - op,
            }
        )
    return {
        "items": items,
        "total": {
            "net_profit": _sum_report_field(items, "net_profit"),
            "recognized_income": _sum_report_field(items, "recognized_income"),
            "recognized_expense": _sum_report_field(items, "recognized_expense"),
            "sales_income": _sum_report_field(items, "sales_income"),
            "studio_other_income": _sum_report_field(items, "studio_other_income"),
            "cost": _sum_report_field(items, "cost"),
            "operating_expense": _sum_report_field(items, "operating_expense"),
            "rebate_income": _sum_report_field(items, "rebate_income"),
            "operating_profit": _sum_report_field(items, "operating_profit"),
        },
    }


# --------------------------------------------------------------------- 运营费用
