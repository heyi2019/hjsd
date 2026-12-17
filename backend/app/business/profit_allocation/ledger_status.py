"""台账分润状态沿用已结算工资快照，未锁定订单按当前规则确认。"""
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from itertools import groupby
from typing import Literal

from sqlalchemy import Select, and_, cast, exists, null, select, true
from sqlalchemy.dialects.postgresql import JSONB, array
from sqlalchemy.orm import Session

from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.orders.order_amounts import ZERO, order_cashflow_profit_by_order
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.order_sale import order_sale_date_expression
from app.shared.orders.profit_allocation import allocation_block_reason
from app.shared.reminder_config import read_reminder_config
from .rule_distribution import distribution_for_rule
from .rules import list_rules, rules_for_orders
from .terms import AllocationCandidate, MatchedRule, company_rate_for_order

AllocationStatus = Literal["pending", "allocated"]
_FETCH_SIZE = 512


@dataclass
class LedgerAllocations:
    """一次台账读取内复用分润依据。无流水的订单也记录零利润，避免反复查询。"""

    profits: dict[int, Decimal] = field(default_factory=dict)
    rules: dict[int, MatchedRule] = field(default_factory=dict)
    confirmed: set[int] = field(default_factory=set)
    profit_start: date | None = None
    sale_dates: dict[int, date] | None = None
    available_rules: list[ProfitAllocationRule] | None = None

    def load_basis(self, db: Session, orders: Sequence[Order | AllocationCandidate]) -> None:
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
    db: Session, orders: Sequence[Order | AllocationCandidate], *, basis: LedgerAllocations | None = None,
) -> set[int]:
    if not orders:
        return set()
    if basis is None:
        basis = LedgerAllocations()
    basis.load_basis(db, orders)
    # 按订单连续读取，保留单内登记顺序（余数归末位），不同时持有全量分配实体。
    stmt = select(OrderProfitAllocation).where(
        order_id_in(OrderProfitAllocation.order_id, [order.id for order in orders])
    ).order_by(OrderProfitAllocation.order_id, OrderProfitAllocation.id).execution_options(yield_per=_FETCH_SIZE)
    confirmed = set()
    for order_id, group in groupby(db.scalars(stmt), key=lambda row: row.order_id):
        rows = list(group)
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
) -> list[AllocationCandidate]:
    latest_contract_status = (
        select(Installment.status).where(Installment.order_id == Order.id)
        .order_by(Installment.id.desc()).limit(1).correlate(Order).scalar_subquery()
    )
    narrowed = stmt.where(Order.status.in_(("COMPLETED", "INSTALLMENT")))
    if basis is None:
        basis = LedgerAllocations()
    if status == "pending":
        basis.profit_start = read_reminder_config(session)["profit_start_date"]

    has_rows = exists(select(OrderProfitAllocation.id).where(OrderProfitAllocation.order_id == Order.id))
    if status == "allocated":
        narrowed = narrowed.where(has_rows)
    # 有起算日或筛选已分润时，批量读取有效售出日供过滤和规则匹配复用。
    read_dates = basis.profit_start is not None or status == "allocated"
    if read_dates:
        basis.sale_dates = {}
    # 工资结算只为已确认的分润写入锁。候选阶段只取快照是否完整，不把全部人员金额带回内存。
    # 缺少绑定或历史快照不完整时仍按原规则核算，不能仅凭一条锁记录确认分润。
    settled = and_(
        Order.profit_rule_id.is_not(None),
        PayrollOrderLock.snapshot["company_rate"].as_string().is_not(None),
        cast(PayrollOrderLock.snapshot, JSONB).has_all(array(["rule_type", "row_amounts", "row_rates"])),
    )
    candidates = narrowed.outerjoin(PayrollOrderLock, PayrollOrderLock.order_id == Order.id).with_only_columns(
        Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id,
        latest_contract_status, order_sale_date_expression() if read_dates else null(),
        has_rows if status == "pending" else true(), settled, maintain_column_froms=True,
    ).execution_options(yield_per=_FETCH_SIZE)
    eligible: list[AllocationCandidate] = []
    assigned: list[AllocationCandidate] = []
    locked: set[int] = set()
    for oid, number, kind, state, rule_id, contract, sale_date, assigned_row, is_settled in session.execute(candidates):
        if basis.profit_start and sale_date and sale_date < basis.profit_start:
            continue
        if allocation_block_reason(state, contract) is not None:
            continue
        if sale_date and basis.sale_dates is not None:
            basis.sale_dates[oid] = sale_date
        order = AllocationCandidate(oid, number, kind, state, rule_id)
        eligible.append(order)
        if assigned_row and is_settled:
            locked.add(oid)
        elif assigned_row:
            assigned.append(order)
    basis.confirmed = locked | confirmed_allocation_ids(session, assigned, basis=basis)
    return [order for order in eligible if (order.id in basis.confirmed) == (status == "allocated")]
