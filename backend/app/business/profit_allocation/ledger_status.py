"""台账分润状态沿用已结算工资快照，未锁定订单按当前规则确认。"""
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from itertools import groupby, starmap
from operator import attrgetter
from typing import Literal

from sqlalchemy import ColumnElement, Select, and_, cast, or_, select, true
from sqlalchemy.dialects.postgresql import JSONB, array
from sqlalchemy.orm import Session, aliased

from app.domain.enums import InstallmentStatus, OrderStatus
from app.domain.payroll import PayrollOrderLock
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.profit_rule import ProfitAllocationRule
from app.shared.orders.order_amounts import ZERO, order_cashflow_profit_by_order
from app.shared.orders.order_filters import order_id_in
from app.shared.orders.order_sale import latest_posted_sale, order_sale_dates
from app.shared.orders.profit_allocation import allocation_block_reason, allocation_date_expression, allocation_dates
from app.shared.reminder_config import read_reminder_config
from .rules.distribution import distribution_for_rule
from .rules.matching import list_rules, rules_for_orders
from .terms import AllocationCandidate, AllocationLine, MatchedRule, company_rate_for_order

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

    def load_basis(self, db: Session, orders: Sequence[Order | AllocationCandidate], *,
                   entry_dates: dict[int, date] | None = None, lock_snapshots: dict[int, dict] | None = None) -> None:
        missing = [order for order in orders if order.id not in self.profits]
        if not missing:
            return
        ids = [order.id for order in missing]
        profits = order_cashflow_profit_by_order(db, order_ids=ids)
        self.profits.update((oid, profits.get(oid, ZERO)) for oid in ids)
        if self.sale_dates is None:
            # 仅最终取消判定需要关联库存，普通台账复用已加载的订单状态。
            if any(order.status == OrderStatus.CANCELLED.value for order in missing):
                self.sale_dates = allocation_dates(db, ids)
            else:
                self.sale_dates = order_sale_dates(db, (
                    order.id for order in missing
                    if order.status in (OrderStatus.COMPLETED.value, OrderStatus.INSTALLMENT.value)
                ))
        dates = {
            oid: self.sale_dates[oid] for oid in ids if oid in self.sale_dates
        }
        # 没有有效归期且未绑定历史规则时，无需读取规则表和工资锁定快照。
        if not dates and all(order.profit_rule_id is None for order in missing):
            return
        if self.available_rules is None:
            self.available_rules = list_rules(db)
        self.rules.update(rules_for_orders(
            db, missing, profits=self.profits, sale_dates=dates, available_rules=self.available_rules,
            entry_dates=entry_dates, lock_snapshots=lock_snapshots,
        ))


def confirmed_allocation_ids(
    db: Session, orders: Sequence[Order | AllocationCandidate], *, basis: LedgerAllocations | None = None,
) -> set[int]:
    if not orders:
        return set()
    if basis is None:
        basis = LedgerAllocations()
    basis.load_basis(db, orders)
    # 只读计算字段，按订单连续分组。单内保持登记顺序，余数归最后配置的人员。
    line = OrderProfitAllocation
    stmt = select(*AllocationLine.columns()).where(
        order_id_in(line.order_id, [order.id for order in orders]),
    ).order_by(line.order_id, line.id).execution_options(yield_per=_FETCH_SIZE)
    confirmed = set()
    lines = starmap(AllocationLine, db.execute(stmt))
    for order_id, group in groupby(lines, key=attrgetter("order_id")):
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
    sale_date_column: ColumnElement[date] | None = None, reminder_config: dict | None = None,
    allocation_by_number: dict[str, int | None] | None = None,
) -> list[AllocationCandidate]:
    # uq_installments_active_order 保证每单至多一份未取消合约，关联不会重复计数。
    narrowed = stmt.where(Order.status.in_(("COMPLETED", "INSTALLMENT", "CANCELLED"))).outerjoin(
        Installment, and_(Installment.order_id == Order.id, Installment.status != InstallmentStatus.CANCELLED.value),
    )
    if basis is None:
        basis = LedgerAllocations()
    if status == "pending":
        config = read_reminder_config(session) if reminder_config is None else reminder_config
        basis.profit_start = config["profit_start_date"]

    has_rows = Order.id.in_(select(OrderProfitAllocation.order_id))
    if status == "allocated":
        narrowed = narrowed.where(has_rows)
    # 分润起算日使用有效售出日或最终取消日，不能用回库前的售出日。
    if basis.profit_start is not None and sale_date_column is None:
        sale = latest_posted_sale(OrderEvent.occurred_on).lateral()
        narrowed = narrowed.outerjoin(sale, true())
        sale_date_column = sale.c.occurred_on
    sale_date_column = allocation_date_expression(sale_date=sale_date_column)
    if basis.profit_start is not None:
        narrowed = narrowed.where(or_(sale_date_column.is_(None), sale_date_column >= basis.profit_start))
    basis.sale_dates = {}
    # 工资结算只为已确认的分润写入锁。候选阶段只取快照是否完整，不把全部人员金额带回内存。
    # 缺少绑定或历史快照不完整时仍按原规则核算，不能仅凭一条锁记录确认分润。
    settled = and_(
        Order.profit_rule_id.is_not(None),
        PayrollOrderLock.snapshot["company_rate"].as_string().is_not(None),
        cast(PayrollOrderLock.snapshot, JSONB).has_all(array(["rule_type", "row_amounts", "row_rates"])),
    )
    # 收件箱和待办只匹配有提醒的订单，随候选取回亏损规则需要的入库日。
    # 全量台账仍按原路径批量查询，避免给所有候选增加库存关联。
    entry_dates = None
    entry_columns = ()
    if allocation_by_number is not None:
        stock = aliased(Account)
        narrowed = narrowed.outerjoin(stock, stock.id == Order.account_id)
        entry_columns = (stock.inventory_entry_at,)
        entry_dates = {}
    candidates = narrowed.outerjoin(PayrollOrderLock, PayrollOrderLock.order_id == Order.id).with_only_columns(
        Order.id, Order.order_no, Order.order_type, Order.status, Order.profit_rule_id,
        Installment.status, sale_date_column,
        has_rows if status == "pending" else true(), settled, PayrollOrderLock.id, *entry_columns, maintain_column_froms=True,
    ).execution_options(yield_per=_FETCH_SIZE)
    eligible: list[AllocationCandidate] = []
    assigned: list[AllocationCandidate] = []
    locked: set[int] = set()
    needs_snapshot = False
    for row in session.execute(candidates):
        oid, number, kind, state, rule_id, contract, sale_date, assigned_row, is_settled, lock_id, *entry = row
        if allocation_block_reason(state, contract, final_with_profit=sale_date is not None) is not None:
            continue
        if sale_date and basis.sale_dates is not None:
            basis.sale_dates[oid] = sale_date
        if entry_dates is not None and entry[0] is not None:
            entry_dates[oid] = entry[0].date()
        order = AllocationCandidate(oid, number, kind, state, rule_id)
        eligible.append(order)
        # 完整的已结算售出单跳过重算。旧快照和最终取消单仍须按原绑定读取。
        if lock_id is not None and (state == "CANCELLED" or (assigned_row and not is_settled)):
            needs_snapshot = True
        if assigned_row and is_settled:
            locked.add(oid)
        elif assigned_row:
            assigned.append(order)
    cancelled = [order for order in eligible if order.status == "CANCELLED"]
    # 候选查询已确认本批重算单均无锁时，省去二次快照查询。后续分页仍自行读取锁。
    recalculate = [*cancelled, *(order for order in assigned if order.status != "CANCELLED")] if cancelled else assigned
    basis.load_basis(session, recalculate, entry_dates=entry_dates, lock_snapshots=None if needs_snapshot else {})
    if cancelled:
        zero = {order.id for order in cancelled if not basis.profits[order.id]}
        eligible = [order for order in eligible if order.id not in zero]
        assigned = [order for order in assigned if order.id not in zero]
    basis.confirmed = locked | confirmed_allocation_ids(session, assigned, basis=basis)
    if allocation_by_number is not None:
        # 调用方可在本次请求内复用已判定订单，未进入候选的订单仍独立核验。
        allocation_by_number.update((order.order_no, order.id if order.id in basis.confirmed else None)
                                    for order in eligible)
    return [order for order in eligible if (order.id in basis.confirmed) == (status == "allocated")]
