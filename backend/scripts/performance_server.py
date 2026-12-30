"""仅供双端巡检的本机只读服务。每个请求单独计数，不输出 SQL、参数或响应。"""
import os
import socket
from contextvars import ContextVar
from time import perf_counter

import uvicorn
from fastapi.responses import Response
from sqlalchemy import event, text
from sqlalchemy.engine import make_url

from app.core.database import get_engine
from app.core.settings import get_settings


def serve():
    settings = get_settings()
    url = make_url(settings.alembic_url)
    if (not settings.is_development or url.database != "heijin_erp_dev"
            or url.host not in {"localhost", "127.0.0.1", "::1"} or url.query):
        raise RuntimeError("巡检仅支持本机开发库 heijin_erp_dev，禁止远程地址和连接参数")
    os.environ["PGOPTIONS"] = "-c default_transaction_read_only=on"
    engine = get_engine()
    with engine.connect() as db:
        if db.scalar(text("SHOW transaction_read_only")) != "on":
            raise RuntimeError("数据库未进入只读模式")
    from app.main import app

    current = ContextVar("request_sql", default=None)
    secret = os.environ.pop("ERP_AUDIT_KEY")

    @event.listens_for(engine, "before_cursor_execute")
    def start_query(conn, cursor, statement, params, context, many):
        context.audit_start = perf_counter()

    @event.listens_for(engine, "after_cursor_execute")
    def finish_query(conn, cursor, statement, params, context, many):
        if (stats := current.get()) is not None:
            stats[0] += 1
            stats[1] += perf_counter() - context.audit_start

    @app.middleware("http")
    async def measure(request, call_next):
        if (request.method != "GET" or not request.url.path.startswith("/api/")
                or request.headers.get("x-audit-key") != secret):
            return Response(status_code=403)
        stats = [0, 0.0]
        token = current.set(stats)
        start = perf_counter()
        try:
            response = await call_next(request)
            response.headers["x-audit-sql"] = str(stats[0])
            response.headers["x-audit-db-ms"] = f"{stats[1] * 1000:.2f}"
            response.headers["x-audit-ms"] = f"{(perf_counter() - start) * 1000:.2f}"
            return response
        finally:
            current.reset(token)

    # 关闭生命周期中的定时任务和外部服务恢复，仅监听回环随机端口。
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        config = uvicorn.Config(app, lifespan="off", access_log=False, log_level="error")
        print(f"AUDIT_PORT={sock.getsockname()[1]}", flush=True)
        uvicorn.Server(config).run(sockets=[sock])


if __name__ == "__main__":
    serve()
