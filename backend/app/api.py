"""应用工厂：异常转换 + CORS + `/api` 路由挂载。

设计要点：
- 金额/编号/权限相关的业务异常一律走 `AppError` → 统一 JSON `{code, message, details}`；
- `app.main` 是唯一入口。
"""
from __future__ import annotations

from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, Response
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from starlette.exceptions import HTTPException as StarletteHTTPException
from uuid import uuid4

from app.core.database import describe_engine, get_engine
from app.core.errors import AppError, ErrorCode
from app.core.validation_messages import validation_message
from app.core.settings import Settings, get_settings
from app.core.request_context import duplicate_confirmation, reset_request_id, set_request_id
from app.core.schemas import EngineInfoOut, HealthOut
from app.settings.field_definitions.router import router as foundation_router
from app.business.inventory_ledger.inventory_ledger_router import router as stocks_router
from app.settings.audit.router import router as audit_router
from app.settings.branding.router import router as branding_router
from app.business.profit_allocation.profit_audit import register_profit_audit
from app.business.profit_allocation.router import router as profit_allocation_router
from app.settings.ai_configuration.artwork.router import router as artwork_settings_router
from app.settings.ai_configuration.openai_network import assistant_router as openai_assistant_router
from app.workbench.artwork.executor_router import router as artwork_executor_router
from app.workbench.artwork.skin_values import router as artwork_values_router
from app.workbench.artwork.router import router as artwork_router
from app.workbench.notifications.router import router as notifications_router
from app.operations.router import router as reporting_router
from app.finance.router import router as finance_router
from app.business.installments.router import router as installments_router
from app.business.orders.router import router as orders_router
from app.business.orders.exporting.router import export_router as order_exports_router
from app.business.orders.importing.router import router as order_imports_router
from app.business.shared.form_config.form_fields_router import router as order_form_fields_router
from app.customers.router import router as parties_router
from app.settings.auth.router import router as auth_router
from app.settings.auth.guest import router as guest_router
from app.settings.auth.collector_settings import router as collector_settings_router
from app.settings.auth.collector_handoff import router as collector_handoff_router
from app.settings.users.members.router import router as users_router
from app.settings.users.roles.router import router as roles_router
from app.settings.users.teams.router import router as teams_router
from app.settings.attachments.router import router as attachments_router
from app.settings.options.dictionary_router import router as dictionary_router
from app.settings.ai_configuration.deepseek import router as ai_configuration_router
from app.settings.ai_training.router import router as ai_training_router
from app.workbench.ai_finder.website_configuration import router as ai_search_configuration_router
from app.settings.options.query_router import router as options_query_router
from app.settings.options.router import router as options_router
from app.workbench.overview.router import router as workbench_router
from app.workbench.weibo_publisher.router import router as weibo_publisher_router
from app.workbench.weibo_publisher.router import state_router as weibo_state_router
from app.workbench.weibo_publisher.router import command_router as weibo_command_router
from app.workbench.ai_finder.router import router as ai_finder_router
from app.workbench.ai_finder.evaluation import router as ai_finder_evaluation_router
from app.settings.lists.router import router as lists_router
from app.business.collaboration import register_cashflow_operations, register_rebate_operations
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.rebates.rebate_create import create_rebate
from app.finance.rebates.rebates import update_rebate


def _register_finance_operations() -> None:
    register_cashflow_operations(create_cashflow)
    register_rebate_operations(create_rebate, update_rebate)


# 独立服务调用和应用工厂共用同一组资金操作。
_register_finance_operations()
register_profit_audit()


def install_exception_handlers(app: FastAPI) -> None:
    """业务异常 → 文档约定的错误结构；参数校验 → 422 并标记具体字段。"""

    @app.exception_handler(StarletteHTTPException)
    async def _handle_framework_http_error(
        _request: Request, exc: StarletteHTTPException
    ) -> JSONResponse:
        code_by_status = {
            401: ErrorCode.AUTH_REQUIRED,
            403: ErrorCode.PERMISSION_DENIED,
            404: ErrorCode.RESOURCE_NOT_FOUND,
            405: ErrorCode.METHOD_NOT_ALLOWED,
        }
        detail = exc.detail
        if isinstance(detail, dict):
            message = str(detail.get("message") or detail.get("detail") or "请求失败")
            code = str(detail.get("code") or code_by_status.get(exc.status_code, ErrorCode.VALIDATION_ERROR))
            details = detail.get("details") or {}
        else:
            message = str(detail or "请求失败")
            code = code_by_status.get(exc.status_code, ErrorCode.VALIDATION_ERROR)
            details = {}
        return JSONResponse(
            status_code=exc.status_code,
            content={"code": code, "message": message, "details": details},
        )

    @app.exception_handler(OperationalError)
    async def _database_conflict(_request: Request, exc: OperationalError) -> JSONResponse:
        # 仅数据库明确中止的死锁和序列化冲突可重试。连接丢失时提交结果仍未知。
        state = getattr(exc.orig, "sqlstate", None) or getattr(exc.orig, "pgcode", None)
        if state not in {"40P01", "40001"}:
            raise exc
        return JSONResponse(status_code=409, content={
            "code": ErrorCode.TRANSACTION_ROLLED_BACK,
            "message": "并发操作冲突，事务已回滚，请刷新后重试。", "details": {},
        })

    @app.exception_handler(AppError)
    async def _handle_app_error(_request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(status_code=exc.http_status, content=exc.to_payload())

    @app.exception_handler(RequestValidationError)
    async def _handle_validation_error(
        _request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        errors = [
            {"field": ".".join(str(item) for item in error.get("loc", ())[1:]), "msg": validation_message(error)}
            for error in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content={
                "code": ErrorCode.VALIDATION_ERROR,
                "message": "请求参数校验失败",
                "details": {"errors": errors},
            },
        )

    @app.exception_handler(ValueError)
    async def _handle_value_error(_request: Request, exc: ValueError) -> JSONResponse:
        return JSONResponse(
            status_code=422,
            content={
                "code": ErrorCode.VALIDATION_ERROR,
                "message": str(exc),
                "details": {},
            },
        )


def create_app(settings: Settings | None = None, *, lifespan=None) -> FastAPI:
    _register_finance_operations()
    settings = settings or get_settings()
    docs_url = "/docs" if settings.is_development else None
    redoc_url = "/redoc" if settings.is_development else None
    openapi_url = "/openapi.json" if settings.is_development else None
    app = FastAPI(
        lifespan=lifespan,
        title=settings.app_name,
        version=settings.app_version,
        description="宜游轩 ERP 当前实现。",
        docs_url=docs_url,
        redoc_url=redoc_url,
        openapi_url=openapi_url,
    )

    origin_regex = settings.cors_origin_regex
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=origin_regex,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["X-Inventory-Detail-Failures"],
    )

    # 响应压缩：列表类端点返回高冗余 JSON（实测 /orders 约 489KB → gzip 约 16KB，压比 ~30x）。
    # 在真实网络（非本机回环）上显著降低大列表传输耗时，直接缓解「换页 / 列表加载慢」。
    # minimum_size=1024：<1KB 的响应不压缩（压缩收益不抵开销）；同时保留已登录态与错误体不动。
    app.add_middleware(GZipMiddleware, minimum_size=1024)

    install_exception_handlers(app)

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        incoming = request.headers.get("X-Request-ID", "").strip()
        request_id = (
            incoming
            if incoming and len(incoming) <= 64 and all(ord(char) >= 32 for char in incoming)
            else uuid4().hex
        )
        token = set_request_id(request_id)
        confirmation = duplicate_confirmation.set(request.headers.get("X-Duplicate-Confirmation"))
        try:
            response = await call_next(request)
            response.headers["X-Request-ID"] = request_id
            return response
        finally:
            duplicate_confirmation.reset(confirmation)
            reset_request_id(token)

    app.include_router(foundation_router, prefix=settings.api_prefix)
    app.include_router(parties_router, prefix=settings.api_prefix)
    app.include_router(order_exports_router, prefix=settings.api_prefix)
    app.include_router(order_imports_router, prefix=settings.api_prefix)
    app.include_router(orders_router, prefix=settings.api_prefix)
    app.include_router(order_form_fields_router, prefix=settings.api_prefix)
    app.include_router(installments_router, prefix=settings.api_prefix)
    app.include_router(finance_router, prefix=settings.api_prefix)
    app.include_router(stocks_router, prefix=settings.api_prefix)
    app.include_router(reporting_router, prefix=settings.api_prefix)
    app.include_router(profit_allocation_router, prefix=settings.api_prefix)
    app.include_router(artwork_settings_router, prefix=settings.api_prefix)
    app.include_router(openai_assistant_router, prefix=settings.api_prefix)
    app.include_router(artwork_executor_router, prefix=settings.api_prefix)
    app.include_router(artwork_values_router, prefix=settings.api_prefix)
    app.include_router(artwork_router, prefix=settings.api_prefix)
    app.include_router(notifications_router, prefix=settings.api_prefix)
    app.include_router(audit_router, prefix=settings.api_prefix)
    app.include_router(branding_router, prefix=settings.api_prefix)
    app.include_router(guest_router, prefix=settings.api_prefix)
    app.include_router(auth_router, prefix=settings.api_prefix)
    app.include_router(collector_settings_router, prefix=settings.api_prefix)
    app.include_router(collector_handoff_router, prefix=settings.api_prefix)
    app.include_router(users_router, prefix=settings.api_prefix)
    app.include_router(roles_router, prefix=settings.api_prefix)
    app.include_router(teams_router, prefix=settings.api_prefix)
    app.include_router(attachments_router, prefix=settings.api_prefix)
    app.include_router(options_query_router, prefix=settings.api_prefix)
    app.include_router(options_router, prefix=settings.api_prefix)
    app.include_router(dictionary_router, prefix=settings.api_prefix)
    app.include_router(ai_configuration_router, prefix=settings.api_prefix)
    app.include_router(ai_training_router, prefix=settings.api_prefix)
    app.include_router(ai_search_configuration_router, prefix=settings.api_prefix)
    app.include_router(workbench_router, prefix=settings.api_prefix)
    app.include_router(weibo_publisher_router, prefix=settings.api_prefix)
    app.include_router(weibo_state_router, prefix=settings.api_prefix)
    app.include_router(weibo_command_router, prefix=settings.api_prefix)
    app.include_router(ai_finder_router, prefix=settings.api_prefix)
    app.include_router(ai_finder_evaluation_router, prefix=settings.api_prefix)
    app.include_router(lists_router, prefix=settings.api_prefix)

    @app.get("/", response_model=EngineInfoOut, tags=["health"])
    def root() -> EngineInfoOut:
        info = describe_engine()
        info["docs"] = "/docs"
        return EngineInfoOut.model_validate(info)

    @app.get(
        f"{settings.api_prefix}/health",
        response_model=HealthOut,
        tags=["health"],
    )
    def health() -> HealthOut | JSONResponse:
        try:
            with get_engine().connect() as connection:
                connection.execute(text("SELECT 1"))
        except Exception:
            return JSONResponse(
                status_code=503,
                content={"status": "error", "database_status": "unavailable"},
            )
        return HealthOut.model_validate(
            {
                "status": "ok",
                "database_status": "ok",
                **describe_engine(),
            }
        )

    return app


__all__ = ["create_app", "install_exception_handlers"]
