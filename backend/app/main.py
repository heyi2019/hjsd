"""ERP 唯一 uvicorn 入口。

```bash
cd backend
PY=/Users/aries/Applications/Python_3.13/bin/python3
$PY -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8123
```

健康：GET /           健康检查：GET /api/health
文档：/docs          业务接口统一前缀：/api

运行时契约以应用自身路由和响应模型为准。
"""
import asyncio
import gc
import logging
from contextlib import asynccontextmanager, contextmanager

from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import configure_mappers

from app.api import create_app
from app.core.database import get_engine, prepare_startup_connections
from app.core.settings import get_settings
from app.domain.base import Base
from app.finance.overview.daily_rollup import daily_worker
from app.finance.reconciliation.proof_scan import start_proof_worker
from app.workbench.artwork.cloud import start_worker
from app.workbench.weibo_publisher import schedule, sessions


@contextmanager
def startup_heap():
    """仅在工作进程接收请求前隔离启动对象，保留运行期各代自动回收。"""
    # 不接管宿主已有的永久代。模块导入和单独构造测试应用不修改进程策略。
    if gc.get_freeze_count():
        yield
        return
    configure_mappers()
    gc.collect()
    gc.freeze()
    try:
        yield
    finally:
        gc.unfreeze()


def check_local_schema(engine: Engine) -> None:
    """启动时一次读取 PostgreSQL 目录，按应用连接的搜索路径核对 ORM 必需表列。"""
    if not get_settings().is_development:
        return
    expected = {table.name: {column.name for column in table.columns}
                for table in Base.metadata.tables.values()}
    actual: dict[str, set[str]] = {}
    try:
        with engine.connect() as connection:
            rows = connection.execute(text("""
                SELECT c.relname, a.attname
                FROM pg_catalog.pg_class c
                LEFT JOIN pg_catalog.pg_attribute a
                  ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                WHERE c.relkind IN ('r', 'p') AND c.relname = ANY(:names)
                  AND pg_catalog.pg_table_is_visible(c.oid)
            """), {"names": list(expected)})
            for table, column in rows:
                columns = actual.setdefault(table, set())
                if column is not None:
                    columns.add(column)
    except SQLAlchemyError as error:
        # 延续启动连接预备的容错策略，异常正文可能含连接信息。
        logging.getLogger(__name__).warning(
            "本地数据库结构检查未完成（%s），请检查连接和权限，恢复后重启后端复核。",
            type(error).__name__,
        )
        return

    missing_tables = sorted(expected.keys() - actual.keys())
    missing_columns = sorted(f"{table}.{column}" for table in actual
                             for column in expected[table] - actual[table])
    issues = []
    if missing_tables:
        issues.append("缺表 " + "、".join(missing_tables))
    if missing_columns:
        issues.append("缺字段 " + "、".join(missing_columns))
    if issues:
        raise RuntimeError(
            f"本地数据库 {engine.url.database} 结构不完整，已停止启动。"
            + "。".join(issues)
            + "。请核对目标库及 alembic current / heads，先备份并在隔离副本验证迁移，"
              "按数据库治理规范升级后重启。未自动修改数据库。"
        )


@asynccontextmanager
async def _lifespan(application):
    with startup_heap():
        async with _workers():
            yield


@asynccontextmanager
async def _workers():
    engine = get_engine()
    await asyncio.to_thread(check_local_schema, engine)
    await asyncio.to_thread(prepare_startup_connections, engine)
    stop = start_worker()
    stop_proofs = start_proof_worker()
    await schedule.restore()
    stop_daily = asyncio.Event()
    daily = asyncio.create_task(daily_worker(get_engine(), stop_daily))
    try:
        yield
    finally:
        stop.set()
        stop_proofs.set()
        stop_daily.set()
        await daily
        await schedule.shutdown()
        await sessions.shutdown()


app = create_app(lifespan=_lifespan)
__all__ = ["app", "create_app", "startup_heap"]
