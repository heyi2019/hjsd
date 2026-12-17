"""资金总览：账户余额与库存成本使用同一 SQL 语句的数据库快照。"""
from datetime import date
from decimal import Decimal
from functools import lru_cache

from sqlalchemy import case, func, select, true
from sqlalchemy.orm import Session

from app.business.inventory.inventory import (
    all_in_stock_order_ids_query,
    in_stock_order_ids_query,
    in_transit_cost_query,
)
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction, InstallmentStatus, InventoryStatus, ReconciliationStatus
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.scope import owner_scope_filter, visible_pool_ids
from app.shared.business_period import business_period, period_start_day
from app.finance.overview.balances import account_totals_query, deposit_totals_query, pool_balance_from_row


def _installment_occupied_query(
    permitted_pools: list[int] | None, cutoff: date, order_scope,
):
    """未结束分期按单计算尚未收回的现金投入，已回本订单不抵减其他订单。"""
    net_paid = case((Cashflow.direction == Direction.OUT.value, Cashflow.amount), else_=-Cashflow.amount)
    per_order = (
        select(func.greatest(func.sum(net_paid), 0).label("occupied"))
        .select_from(Order)
        .join(Installment, Installment.order_id == Order.id)
        .outerjoin(Account, Account.id == Order.account_id)
        .join(Cashflow, Cashflow.order_id == Order.id)
        .where(
            Installment.status.in_((
                InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value,
                InstallmentStatus.OVERDUE.value, InstallmentStatus.DEFAULTED.value,
            )),
            Account.inventory_status.is_distinct_from(InventoryStatus.IN_STOCK.value),
            Cashflow.deleted_at.is_(None),
            Cashflow.occurred_on <= cutoff,
            Cashflow.source_type.notin_((CashflowSourceType.DEPOSIT.value, CashflowSourceType.TRANSFER.value)),
        )
        .group_by(Order.id)
    )
    # 流水已通过外键归属账户，有账户权限限制时直接过滤流水。
    if permitted_pools is not None:
        per_order = per_order.where(Cashflow.pool_id.in_(permitted_pools))
    if order_scope is not None:
        per_order = per_order.where(order_scope)
    return select(func.coalesce(func.sum(per_order.subquery().c.occupied), 0))


def _overview_statement(permitted_pools, cutoff: date, start: date, stock_ids, order_scope):
    flows = account_totals_query(
        permitted_pools, as_of=cutoff, period_start=start, include_details=True,
    ).cte("pool_flows")
    pool_ids = select(flows.c.pool_id)
    stock_orders = stock_ids.cte("in_stock_orders")
    stock_order_ids = select(stock_orders.c.id)
    deposits = deposit_totals_query(permitted_pools, as_of=cutoff, in_stock_order_ids=stock_order_ids).cte("pool_deposits")
    inventory = in_transit_cost_query(stock_order_ids, pool_ids=permitted_pools)
    installments = _installment_occupied_query(permitted_pools, cutoff, order_scope)

    # 无可见资金账户时仍返回一行零值汇总。
    anchor = select(
        func.count().label("open_count"),
        func.sum(func.abs(Reconciliation.difference)).label("open_difference"),
    ).where(
        Reconciliation.pool_id.in_(pool_ids),
        Reconciliation.status == ReconciliationStatus.OPEN.value,
        Reconciliation.reconciled_on <= cutoff,
    ).subquery()
    return (
        select(
            flows.c.pool_id.label("id"), flows.c.code, flows.c.name, flows.c.pool_type,
            anchor.c.open_count, anchor.c.open_difference,
            flows.c.adjustment, flows.c.period_adjustment, flows.c.period_income, flows.c.period_expense,
            flows.c.transfer_period_income, flows.c.transfer_period_expense,
            flows.c.status, flows.c.is_default, flows.c.note,
            flows.c.income, flows.c.expense, flows.c.transfer_in,
            flows.c.transfer_out, deposits.c.held, deposits.c.held_in_stock,
            installments.scalar_subquery().label("installment_occupied"),
            inventory.scalar_subquery().label("in_transit_cost"),
        )
        .select_from(
            anchor.outerjoin(flows, true())
            .outerjoin(deposits, deposits.c.pool_id == flows.c.pool_id)
        )
        .order_by(flows.c.pool_id)
    )


@lru_cache(maxsize=8)
def _unrestricted_overview_statement(cutoff: date, start: date):
    # 仅复用无权限参数的 SQL 表达式，每个请求都在自己的事务内重新读取。
    return _overview_statement(None, cutoff, start, all_in_stock_order_ids_query(), None)


def finance_overview_summary(session: Session, *, user: CurrentUser) -> dict:
    """按用户范围在一个语句快照中汇总可见资金账户和在库成本。"""
    permitted_pools = visible_pool_ids(user)
    cutoff = date.today()
    start, end = business_period(cutoff, period_start_day(session))
    if permitted_pools is None and (user.is_admin or user.owner_scope == "ALL"):
        stmt = _unrestricted_overview_statement(cutoff, start)
    else:
        stmt = _overview_statement(
            permitted_pools, cutoff, start, in_stock_order_ids_query(session, user=user),
            owner_scope_filter(Order.owner_id, user, session),
        )
    rows = session.execute(stmt).all()
    items = []
    zero = Decimal("0.00")
    available = held = overlap = adjustment = transfer_in = transfer_out = income = expense = zero
    for row in rows:
        if row.id is None:
            continue
        items.append({
            **pool_balance_from_row(row),
            "pool_type": row.pool_type,
            "status": row.status,
            "is_default": row.is_default,
            "note": row.note,
        })
        available += items[-1]["available"]
        held += items[-1]["deposit_held"]
        # 在库订单的在押余额已经包含在 OUT − IN 中。
        overlap += row.held_in_stock or zero
        adjustment += row.period_adjustment
        transfer_in += row.transfer_period_income
        transfer_out += row.transfer_period_expense
        income += row.period_income - row.transfer_period_income
        expense += row.period_expense - row.transfer_period_expense
    cost = to_money(rows[0].in_transit_cost)
    installment_occupied = to_money(rows[0].installment_occupied)
    return {
        "period": {
            "end": end,
            "start": start,
            "as_of": cutoff,
            "opening": available - (income - expense) - (transfer_in - transfer_out) - adjustment,
            "adjustment": adjustment,
            "inflow": income,
            "outflow": expense,
            "net": income - expense,
            "transfer_in": transfer_in,
            "transfer_out": transfer_out,
        },
        "open_count": rows[0].open_count,
        "open_difference": to_money(rows[0].open_difference or zero),
        "installment_occupied": installment_occupied,
        "inventory_occupied": cost - overlap,
        "deposit_overlap": overlap,
        "items": items,
        "available": available,
        "deposit_held": held,
        "in_transit_cost": cost,
        "total_funds": available + held + cost - overlap + installment_occupied,
    }
