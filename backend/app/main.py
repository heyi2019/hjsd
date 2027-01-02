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
from contextlib import asynccontextmanager, contextmanager

from sqlalchemy.orm import configure_mappers

from app.api import create_app
from app.core.database import get_engine, prepare_startup_connections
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


@asynccontextmanager
async def _lifespan(application):
    with startup_heap():
        async with _workers():
            yield


@asynccontextmanager
async def _workers():
    await asyncio.to_thread(prepare_startup_connections, get_engine())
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
