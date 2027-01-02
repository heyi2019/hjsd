"""后台按批归并已提交日额。查询始终读取全部可见部分，不依赖任务进度。"""
import asyncio
import logging

from sqlalchemy import literal, literal_column, select, text

from app.domain.options import OptionSet
from app.domain.trade_models.account_daily import READY_SQL
from app.domain.trade_models.check_days import CHECK_READY, rebuild_check_days
from app.shared.business_period import PERIOD_CONFIG_CODE, parse_period_start_day

_BATCH = 2048
_log = logging.getLogger(__name__)


def daily_settings(session, *, require_checks=False):
    """与周期同次读取部署状态，旧库或缺少触发器时走原流水。"""
    ready = READY_SQL + (" AND " + CHECK_READY if require_checks else "")
    option, enabled = session.execute(
        select(OptionSet, literal_column(ready).label("daily_ready"))
        .select_from(select(literal(1)).subquery())
        .outerjoin(OptionSet, OptionSet.code == PERIOD_CONFIG_CODE)
    ).one()
    return parse_period_start_day(option), enabled


def merge_daily_parts(connection, batch_size: int = _BATCH) -> int:
    """独立事务内领取、删除、累加。不能用最大 ID 作水位，并发事务可能逆序提交。"""
    if not connection.scalar(text("SELECT pg_try_advisory_xact_lock(189721, 24)")):
        return 0
    if not connection.scalar(text("SELECT " + READY_SQL)):
        return 0
    return connection.scalar(text("""
        WITH moved AS (
            DELETE FROM account_daily_parts WHERE pending AND id = ANY(ARRAY(
                SELECT id FROM account_daily_parts WHERE pending ORDER BY id LIMIT :batch
            )) RETURNING *
        ), merged AS (
            INSERT INTO account_daily_parts AS dest
                (team_id,pool_id,day,direction,is_transfer,amount,entries,pending)
            SELECT team_id,pool_id,day,direction,is_transfer,sum(amount),sum(entries),false
            FROM moved GROUP BY 1,2,3,4,5
            ON CONFLICT (team_id,pool_id,day,direction,is_transfer) WHERE NOT pending
            DO UPDATE SET amount=dest.amount+excluded.amount, entries=dest.entries+excluded.entries
        )
        SELECT count(*) FROM moved
    """), {"batch": batch_size})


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


def _run_batch(engine):
    with engine.begin() as connection:
        connection.exec_driver_sql("SET LOCAL lock_timeout='1s'")
        connection.exec_driver_sql("SET LOCAL statement_timeout='5s'")
        moved = merge_daily_parts(connection)
    with engine.begin() as connection:
        connection.exec_driver_sql("SET LOCAL lock_timeout='1s'")
        connection.exec_driver_sql("SET LOCAL statement_timeout='5s'")
        refreshed = refresh_check_days(connection, _BATCH)
    return max(moved, refreshed)


async def daily_worker(engine, stop: asyncio.Event):
    while not stop.is_set():
        try:
            moved = await asyncio.to_thread(_run_batch, engine)
            delay = 0.05 if moved == _BATCH else 10
        except Exception as exc:
            _log.error("账户日额合并失败，稍后重试（%s）", type(exc).__name__)
            delay = 30
        try:
            await asyncio.wait_for(stop.wait(), timeout=delay)
        except TimeoutError:
            pass
