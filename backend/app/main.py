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
import gc
from contextlib import asynccontextmanager

from app.api import create_app
from app.finance.reconciliation.proof_scan import start_proof_worker
from app.workbench.artwork.cloud import start_worker
from app.workbench.weibo_publisher import schedule, sessions


@asynccontextmanager
async def _lifespan(application):
    stop = start_worker()
    stop_proofs = start_proof_worker()
    await schedule.restore()
    try:
        yield
    finally:
        stop.set()
        stop_proofs.set()
        await schedule.shutdown()
        await sessions.shutdown()


app = create_app(lifespan=_lifespan)
# 路由与响应模型构建会留下大量临时对象。在开始接收请求前清理一次，避免首次交互触发全代回收。
gc.collect()

__all__ = ["app", "create_app"]
