"""资金总览：账户余额与库存成本使用同一 SQL 语句的数据库快照。"""
from datetime import date
from decimal import Decimal

from sqlalchemy import literal, select, true
from sqlalchemy.orm import Session

from app.business.inventory.inventory import in_stock_order_ids_query, in_transit_cost_query
from app.core.money import to_money
from app.core.security import CurrentUser
from app.domain.foundation import Pool
from app.finance.balances import cashflow_totals_query, deposit_totals_query, pool_balance_from_row


def finance_overview_summary(session: Session, *, user: CurrentUser) -> dict:
    """按用户范围在一个语句快照中汇总可见资金账户和在库成本。"""
    visible_pools = select(
        Pool.id, Pool.code, Pool.name, Pool.pool_type,
        Pool.status, Pool.is_default, Pool.note,
    )
    if not (user.is_admin or user.owner_scope == "ALL"):
        visible_pools = visible_pools.where(Pool.id.in_(user.pool_ids))
    pools = visible_pools.cte("visible_pools")

    pool_ids = select(pools.c.id)
    cutoff = date.today()
    flows = cashflow_totals_query(pool_ids, as_of=cutoff).cte("pool_flows")
    stock_orders = in_stock_order_ids_query(session, user=user).cte("in_stock_orders")
    stock_order_ids = select(stock_orders.c.id)
    deposits = deposit_totals_query(pool_ids, as_of=cutoff, in_stock_order_ids=stock_order_ids).cte("pool_deposits")
    inventory = in_transit_cost_query(stock_order_ids)

    # 即使没有可见资金账户，也要返回一行，以保留可见库存成本。
    anchor = select(literal(1).label("id")).subquery()
    stmt = (
        select(
            pools.c.id, pools.c.code, pools.c.name, pools.c.pool_type,
            pools.c.status, pools.c.is_default, pools.c.note,
            flows.c.income, flows.c.expense, flows.c.transfer_in,
            flows.c.transfer_out, deposits.c.held, deposits.c.held_in_stock,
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
    return {
        "items": items,
        "available": available,
        "deposit_held": held,
        "in_transit_cost": cost,
        "total_funds": available + held + cost - overlap,
    }
