"""仅供双端巡检的本机只读服务。每个请求单独计数，不输出 SQL、参数或响应。"""
import gc
import os
import socket
import sys
from contextvars import ContextVar
from time import perf_counter

import uvicorn
from fastapi.responses import Response
from sqlalchemy import event, text
from sqlalchemy.engine import make_url

from app.core.database import get_engine, prepare_startup_connections
from app.core.settings import get_settings


def instrument_checkout(engine, current):
    """仅巡检进程使用。各阶段耗时必须来自同一次最慢的连接获取。"""
    active = ContextVar("checkout_spans", default=None)
    connect = engine.pool.connect

    def timed(operation, name):
        def measure(*args, **kwargs):
            spans = active.get()
            if spans is None:
                return operation(*args, **kwargs)
            start = perf_counter()
            try:
                return operation(*args, **kwargs)
            finally:
                spans[name] += perf_counter() - start
        return measure

    def timed_connect():
        stats = current.get()
        if stats is None:
            return connect()
        spans = {"open": 0.0, "ping": 0.0}
        token = active.set(spans)
        start = perf_counter()
        try:
            return connect()
        finally:
            elapsed = perf_counter() - start
            active.reset(token)
            if elapsed > stats["checkout"]:
                stats.update(checkout=elapsed, checkout_spans=spans)

    engine.dialect.connect = timed(engine.dialect.connect, "open")
    engine.dialect.do_ping = timed(engine.dialect.do_ping, "ping")
    engine.pool.connect = timed_connect


def serve():
    settings = get_settings()
    url = make_url(settings.alembic_url)
    isolated = os.getenv("ERP_PERFORMANCE_GATE") == "1"
    if isolated and (url.host != "127.0.0.1" or str(url.port) != os.getenv("ERP_PERF_PORT")):
        raise RuntimeError("门禁必须连接本轮临时端口")
    expected = "heijin_perf_e2e" if isolated else "heijin_erp_dev"
    if (not settings.is_development or url.database != expected
            or url.host not in {"localhost", "127.0.0.1", "::1"} or url.query):
        raise RuntimeError("巡检仅支持指定本机库，禁止远程地址和连接参数")
    os.environ["PGOPTIONS"] = "-c default_transaction_read_only=on"
    engine = get_engine()
    with engine.connect() as db:
        if db.scalar(text("SHOW transaction_read_only")) != "on":
            raise RuntimeError("数据库未进入只读模式")
    # 探针关闭 lifespan，沿用服务启动时相同的连接准备，不预读业务数据。
    prepare_startup_connections(engine)
    from app.main import app, startup_heap

    current = ContextVar("request_sql", default=None)
    secret = os.environ.pop("ERP_AUDIT_KEY")

    instrument_checkout(engine, current)

    @event.listens_for(engine, "before_cursor_execute")
    def start_query(conn, cursor, statement, params, context, many):
        if (stats := current.get()) is not None:
            stats["started"] += 1
            context.audit_index = stats["started"]
            context.audit_gc = gc_total
            context.audit_start = perf_counter()

    @event.listens_for(engine, "after_cursor_execute")
    def finish_query(conn, cursor, statement, params, context, many):
        if (stats := current.get()) is not None:
            elapsed = perf_counter() - context.audit_start
            stats["count"] += 1
            stats["total"] += elapsed
            if elapsed > stats["slowest"] or not stats["index"]:
                stats["slowest"] = elapsed
                stats["index"] = context.audit_index
                stats["slowest_gc"] = gc_total - context.audit_gc

    # 只观察进程级全代回收。并发请求可同时重叠同一段暂停，不从耗时中扣除。
    gc_start = gc_total = 0.0

    def observe_gc(phase, info):
        nonlocal gc_start, gc_total
        if info["generation"] != 2:
            return
        if phase == "start":
            gc_start = perf_counter()
        elif gc_start:
            gc_total += perf_counter() - gc_start
            gc_start = 0.0

    @app.middleware("http")
    async def measure(request, call_next):
        if (request.method != "GET" or not request.url.path.startswith("/api/")
                or request.headers.get("x-audit-key") != secret):
            return Response(status_code=403)
        stats = dict(started=0, count=0, total=0.0, slowest=0.0, index=0, slowest_gc=0.0, checkout=0.0)
        token = current.set(stats)
        previous_gc = gc_total
        start = perf_counter()
        try:
            response = await call_next(request)
            response.headers["x-audit-sql"] = str(stats["count"])
            response.headers["x-audit-db-ms"] = f"{stats['total'] * 1000:.2f}"
            response.headers["x-audit-slowest-ms"] = f"{stats['slowest'] * 1000:.2f}"
            response.headers["x-audit-checkout-ms"] = f"{stats['checkout'] * 1000:.2f}"
            for stage, duration in stats.get("checkout_spans", {}).items():
                response.headers[f"x-audit-{stage}-ms"] = f"{duration * 1000:.2f}"
            response.headers["x-audit-ms"] = f"{(perf_counter() - start) * 1000:.2f}"
            overlap = gc_total - previous_gc
            response.headers["x-audit-gc-ms"] = f"{overlap * 1000:.2f}"
            if stats["index"]:
                response.headers["x-audit-slowest-index"] = str(stats["index"])
                response.headers["x-audit-slowest-gc-ms"] = f"{stats['slowest_gc'] * 1000:.2f}"
            if overlap > 0:
                template = getattr(request.scope.get("route"), "path", "unknown")
                print(f"全代回收重叠 {template} {overlap * 1000:.2f}ms，请求 {response.headers['x-audit-ms']}ms",
                      file=sys.stderr, flush=True)
            return response
        finally:
            current.reset(token)

    # 关闭生命周期中的定时任务和外部服务恢复，仅监听回环随机端口。
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        config = uvicorn.Config(app, lifespan="off", access_log=False, log_level="error")
        print(f"AUDIT_PORT={sock.getsockname()[1]}", flush=True)
        gc.callbacks.append(observe_gc)
        try:
            with startup_heap():
                uvicorn.Server(config).run(sockets=[sock])
        finally:
            gc.callbacks.remove(observe_gc)


if __name__ == "__main__":
    serve()
