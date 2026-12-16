"""资金总览：账户余额与库存成本使用同一 SQL 语句的数据库快照。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import case, func, select, true
from sqlalchemy.orm import Session

from app.business.inventory.inventory import in_stock_order_ids_query, in_transit_cost_query
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.enums import CashflowSourceType, Direction, InstallmentStatus, InventoryStatus, ReconciliationStatus
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import Cashflow, Reconciliation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order
from app.shared.scope import owner_scope_filter, visible_pool_ids
from app.shared.business_period import business_period, period_start_day
from app.finance.overview.balances import account_totals_query, deposit_totals_query, pool_balance_from_row


def _installment_occupied_query(session: Session, user: CurrentUser, pool_ids, cutoff: date):
    """未结束分期按单计算尚未收回的现金投入，已回本订单不抵减其他订单。"""
    net_paid = case((Cashflow.direction == Direction.OUT.value, Cashflow.amount), else_=-Cashflow.amount)
    per_order = (
        select(func.greatest(func.sum(net_paid), 0).label("occupied"))
        .select_from(Order)
        .join(Installment, Installment.order_id == Order.id)
        .join(Cashflow, Cashflow.order_id == Order.id)
        .where(
            Installment.status.in_((
                InstallmentStatus.PENDING.value, InstallmentStatus.ACTIVE.value,
                InstallmentStatus.OVERDUE.value, InstallmentStatus.DEFAULTED.value,
            )),
            ~select(Account.id).where(
                Account.id == Order.account_id, Account.inventory_status == InventoryStatus.IN_STOCK.value,
            ).exists(),
            Cashflow.pool_id.in_(pool_ids),
            Cashflow.deleted_at.is_(None),
            Cashflow.occurred_on <= cutoff,
            Cashflow.source_type.notin_((CashflowSourceType.DEPOSIT.value, CashflowSourceType.TRANSFER.value)),
        )
        .group_by(Order.id)
    )
    scope = owner_scope_filter(Order.owner_id, user, session)
    if scope is not None:
        per_order = per_order.where(scope)
    return select(func.coalesce(func.sum(per_order.subquery().c.occupied), 0))


def finance_overview_summary(session: Session, *, user: CurrentUser) -> dict:
    """按用户范围在一个语句快照中汇总可见资金账户和在库成本。"""
    visible_pools = select(
        Pool.id, Pool.code, Pool.name, Pool.pool_type,
        Pool.status, Pool.is_default, Pool.note,
    )
    permitted_pools = visible_pool_ids(user)
    if permitted_pools is not None:
        visible_pools = visible_pools.where(Pool.id.in_(permitted_pools))
    pools = visible_pools.cte("visible_pools")

    pool_ids = select(pools.c.id)
    cutoff = date.today()
    start, end = business_period(cutoff, period_start_day(session))
    flows = account_totals_query(pool_ids, as_of=cutoff, period_start=start).cte("pool_flows")
    stock_orders = in_stock_order_ids_query(session, user=user).cte("in_stock_orders")
    stock_order_ids = select(stock_orders.c.id)
    deposits = deposit_totals_query(pool_ids, as_of=cutoff, in_stock_order_ids=stock_order_ids).cte("pool_deposits")
    inventory = in_transit_cost_query(stock_order_ids)
    installments = _installment_occupied_query(session, user, pool_ids, cutoff)

    # 即使没有可见资金账户，也要返回一行，以保留可见库存成本。
    anchor = select(
        func.count().label("open_count"),
        func.sum(func.abs(Reconciliation.difference)).label("open_difference"),
    ).where(
        Reconciliation.pool_id.in_(pool_ids),
        Reconciliation.status == ReconciliationStatus.OPEN.value,
        Reconciliation.reconciled_on <= cutoff,
    ).subquery()
    stmt = (
        select(
            pools.c.id, pools.c.code, pools.c.name, pools.c.pool_type,
            anchor.c.open_count, anchor.c.open_difference,
            flows.c.adjustment, flows.c.period_adjustment, flows.c.period_income, flows.c.period_expense,
            flows.c.transfer_period_income, flows.c.transfer_period_expense,
            pools.c.status, pools.c.is_default, pools.c.note,
            flows.c.income, flows.c.expense, flows.c.transfer_in,
            flows.c.transfer_out, deposits.c.held, deposits.c.held_in_stock,
            installments.scalar_subquery().label("installment_occupied"),
            inventory.scalar_subquery().label("in_transit_cost"),
        )
        .select_from(
            anchor.outerjoin(pools, true())
            .outerjoin(flows, flows.c.pool_id == pools.c.id)
            .outerjoin(deposits, deposits.c.pool_id == pools.c.id)
        )
        .order_by(pools.c.id)
    )
    rows = session.execute(stmt).all()
    items = []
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
    zero = Decimal("0.00")
    available = sum((item["available"] for item in items), zero)
    held = sum((item["deposit_held"] for item in items), zero)
    # 关联在库订单的在押余额已经包含在 OUT − IN 中。
    overlap = sum((row.held_in_stock or zero for row in rows), zero)
    cost = to_money(rows[0].in_transit_cost)
    installment_occupied = to_money(rows[0].installment_occupied)
    adjustment = sum((row.period_adjustment or zero for row in rows), zero)
    transfer_in = sum((row.transfer_period_income or zero for row in rows), zero)
    transfer_out = sum((row.transfer_period_expense or zero for row in rows), zero)
    income = sum((row.period_income or zero for row in rows), zero) - transfer_in
    expense = sum((row.period_expense or zero for row in rows), zero) - transfer_out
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
