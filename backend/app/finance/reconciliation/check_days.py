"""历史日结与已失效日期的原流水在同一对账快照内合计。"""
from sqlalchemy import func, select, text, true, tuple_

from app.domain.enums import CashflowSourceType, Direction
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.check_days import CHECK_READY, CheckDay, rebuild_check_days
from app.shared.orders.order_amounts import business_cashflow_filter


def refresh_check_days(connection, limit=2048):
    """只消费本批可见标记。重算期间提交的写入保留标记，读取仍回查原流水。"""
    if not connection.scalar(text("SELECT pg_try_advisory_xact_lock(189721, 25) AND " + CHECK_READY)):
        return 0
    connection.exec_driver_sql("LOCK TABLE cashflow IN ACCESS SHARE MODE")
    rows = connection.execute(text("""
        DELETE FROM cashflow_check_days WHERE id = ANY(ARRAY(
            SELECT id FROM cashflow_check_days WHERE entries IS NULL ORDER BY id LIMIT :limit
        )) RETURNING pool_id,day
    """), {"limit": limit}).all()
    if not rows:
        return 0
    pools, days = zip(*set(rows))
    keys = {"pools": list(pools), "days": list(days)}
    connection.execute(text("""
        DELETE FROM cashflow_check_days WHERE entries IS NOT NULL
        AND (pool_id,day) IN (SELECT * FROM unnest(:pools, :days))
    """), keys)
    rebuild_check_days(connection, changed=keys)
    return len(rows)


def _day_scope(visible, today):
    scope = [CheckDay.day <= today]
    if visible is not None:
        scope.append(CheckDay.pool_id.in_(visible))
    return scope


def large_backlog(session, visible, today):
    # 500 万流水密集样本中，8 个日期的索引回查接近一次顺序聚合。
    # 只按可见账户和日期去重，同日重复补录不放大范围。
    dates = select(CheckDay.pool_id, CheckDay.day).where(
        *_day_scope(visible, today), CheckDay.entries.is_(None),
    ).distinct().offset(8)
    return session.scalar(select(dates.exists()))


def check_totals(visible, start, today):
    scope = _day_scope(visible, today)
    keys = (CheckDay.pool_id, CheckDay.day)
    dirty = select(*keys).where(*scope, CheckDay.entries.is_(None)).distinct().cte("dirty_days")
    stable = select(
        *keys, CheckDay.entries, CheckDay.inflow, CheckDay.outflow, CheckDay.received, CheckDay.sent,
    ).where(*scope, CheckDay.entries.is_not(None), tuple_(*keys).not_in(select(dirty)))
    transfer = Cashflow.source_type == CashflowSourceType.TRANSFER.value
    incoming = Cashflow.direction == Direction.IN.value
    # 关联子查询按账户、日期走复合索引，不让少量失效行触发全历史扫描。
    actual = select(
        func.count().label("entries"),
        func.sum(Cashflow.amount).filter(~transfer, incoming).label("inflow"),
        func.sum(Cashflow.amount).filter(~transfer, ~incoming).label("outflow"),
        func.sum(Cashflow.amount).filter(transfer, incoming).label("received"),
        func.sum(Cashflow.amount).filter(transfer, ~incoming).label("sent"),
    ).where(
        Cashflow.pool_id == dirty.c.pool_id, Cashflow.occurred_on == dirty.c.day,
        Cashflow.deleted_at.is_(None), business_cashflow_filter(),
    ).correlate(dirty).lateral()
    live = select(dirty.c.pool_id, dirty.c.day, *actual.c).select_from(dirty.join(actual, true()))
    days = stable.union_all(live).subquery()
    current = days.c.day >= start
    net = (func.coalesce(days.c.inflow, 0) + func.coalesce(days.c.received, 0)
           - func.coalesce(days.c.outflow, 0) - func.coalesce(days.c.sent, 0))
    return select(
        days.c.pool_id, func.sum(net).filter(~current).label("prior"),
        func.sum(days.c.entries).filter(current).label("flow_count"),
        *(func.sum(days.c[key]).filter(current).label(key) for key in ("inflow", "outflow", "received", "sent")),
    ).group_by(days.c.pool_id).subquery()
