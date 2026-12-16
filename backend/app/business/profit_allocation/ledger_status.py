"""台账只将当前规则下可确认的分配记录计为已分润。"""
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Literal

from sqlalchemy import Select, exists, select
from sqlalchemy.orm import Session, defer

from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment
from app.shared.orders.profit_allocation import allocation_block_reason
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.orders.order_amounts import ZERO, order_cashflow_profit_by_order
from app.shared.orders.order_sale import order_sale_dates
from app.shared.reminder_config import read_reminder_config
from .rule_distribution import distribution_for_rule
from .rules import list_rules, rules_for_orders
from .terms import MatchedRule, company_rate_for_order

AllocationStatus = Literal["pending", "allocated"]


@dataclass
class LedgerAllocations:
    """一次台账读取内复用分润依据。无流水的订单也记录零利润，避免反复查询。"""

    profits: dict[int, Decimal] = field(default_factory=dict)
    rules: dict[int, MatchedRule] = field(default_factory=dict)
    confirmed: set[int] = field(default_factory=set)
    profit_start: date | None = None
    sale_dates: dict[int, date] | None = None
    available_rules: list[ProfitAllocationRule] | None = None

    def load_basis(self, db: Session, orders: list[Order]) -> None:
        missing = [order for order in orders if order.id not in self.profits]
        if not missing:
            return
        ids = [order.id for order in missing]
        profits = order_cashflow_profit_by_order(db, order_ids=ids)
        self.profits.update((oid, profits.get(oid, ZERO)) for oid in ids)
        if self.available_rules is None:
            self.available_rules = list_rules(db)
        dates = None if self.sale_dates is None else {
            oid: self.sale_dates[oid] for oid in ids if oid in self.sale_dates
        }
        self.rules.update(rules_for_orders(
            db, missing, profits=self.profits, sale_dates=dates, available_rules=self.available_rules,
        ))


def confirmed_allocation_ids(
    db: Session, orders: list[Order], *, basis: LedgerAllocations | None = None,
) -> set[int]:
    if not orders:
        return set()
    by_order = defaultdict(list)
    for row in db.scalars(select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id.in_([order.id for order in orders])
    ).order_by(OrderProfitAllocation.id)):
        by_order[row.order_id].append(row)
    if not by_order:
        return set()
    if basis is None:
        basis = LedgerAllocations()
    basis.load_basis(db, [order for order in orders if order.id in by_order])
    confirmed = set()
    for order_id, rows in by_order.items():
        profit = basis.profits[order_id]
        rule = basis.rules.get(order_id)
        rate = company_rate_for_order(profit, rule=rule, allocations=rows)
        if rate is not None:
            _, _, _, needs_adjustment = distribution_for_rule(rows, profit, rate, rule)
            if not needs_adjustment:
                confirmed.add(order_id)
    return confirmed


def matching_allocation_orders(
    session: Session, stmt: Select, status: AllocationStatus, *, basis: LedgerAllocations | None = None,
) -> list[Order]:
    latest_contract_status = (
        select(Installment.status).where(Installment.order_id == Order.id)
        .order_by(Installment.id.desc()).limit(1).correlate(Order).scalar_subquery()
    )
    narrowed = stmt.where(Order.status.in_(("COMPLETED", "INSTALLMENT")))
    # 「已分润」筛选的订单必然有分配记录：先用 EXISTS 圈定候选集，
    # 避免全量加载所有完结订单后再逐个确认（完结订单越多收益越大）。
    if status == "allocated":
        narrowed = narrowed.where(
            exists(select(OrderProfitAllocation.id).where(OrderProfitAllocation.order_id == Order.id))
        )
    # 分润状态判定只需 id/status/profit_rule_id/order_no 窄字段；
    # defer 掉 JSONB 大字段（账号快照/表单扩展/选项快照）与备注，避免逐行搬运大字段。
    candidates = narrowed.add_columns(latest_contract_status).options(
        defer(Order.account_snapshot),
        defer(Order.form_extra),
        defer(Order.option_label_snapshot),
        defer(Order.note),
    )
    eligible = [order for order, contract in session.execute(candidates)
                if allocation_block_reason(order.status, contract) is None]
    if basis is None:
        basis = LedgerAllocations()
    if status == "pending":
        basis.profit_start = read_reminder_config(session)["profit_start_date"]
        if basis.profit_start:
            basis.sale_dates = order_sale_dates(session, (order.id for order in eligible))
    basis.confirmed = confirmed_allocation_ids(session, eligible, basis=basis)
    if basis.profit_start and basis.sale_dates:
        eligible = [order for order in eligible
                    if order.id not in basis.sale_dates or basis.sale_dates[order.id] >= basis.profit_start]
    return [order for order in eligible if (order.id in basis.confirmed) == (status == "allocated")]
