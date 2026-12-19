"""API-01 全局 API 契约护栏：业务 JSON 接口必须声明响应模型。"""
from __future__ import annotations

from typing import Any


# 只登记「无法按 status_code 自动判定」的无响应模型路由（GET 文件流下载）。
# 204 DELETE 由 test_every_json_api_route_declares_response_model 按 status_code 自动豁免，
# 不再手工登记——手工清单会随端点增删持续漏配（2026-11-29 实测 14 处 204 仅登记 11 条）。
NON_JSON_ROUTES = frozenset(
    {
        ("GET", "/api/reports/{report_name}/export.csv"),
        ("GET", "/api/reports/analysis/{dimension}/export.csv"),
        ("GET", "/api/attachments/{attachment_id}/download"),
        ("GET", "/api/wechat/messages/{message_id}/voice"),
        ("GET", "/api/wechat/messages/{message_id}/image"),
        ("GET", "/api/wechat/messages/{message_id}/voice/download"),
        ("GET", "/api/wechat/messages/{message_id}/image/download"),
        ("GET", "/api/ai-finder/image"),
        ("GET", "/api/workbench/day-schedule/images/{period}/{digest}"),
        ("GET", "/api/workbench/login-background/images/{period}/{digest}"),
        ("GET", "/api/artwork/assets/{asset_id}/content"),
        ("GET", "/api/artwork-executor/jobs/{job_id}/assets/{asset_id}"),
        ("GET", "/api/orders/export.csv"),
        ("GET", "/api/orders/export.xlsx"),
        ("GET", "/api/order-imports/template.xlsx"),
        ("GET", "/api/studio-imports/template"),
        ("GET", "/api/payroll-imports/template"),
        ("GET", "/api/stocks/export.csv"),
        ("GET", "/api/customers/export.csv"),
        ("GET", "/api/installments/export.csv"),
        ("GET", "/api/installments/export.xlsx"),
        ("GET", "/api/cashflows/export.csv"),
        ("GET", "/api/stocks/inventory/ledger/export.csv"),
        ("GET", "/api/stocks/inventory/ledger/export.xlsx"),
    }
)


def test_api_routes_use_unversioned_prefix(app):
    from fastapi.testclient import TestClient

    paths = {getattr(route, "path", "") for route in app.routes}
    assert "/api/pools" in paths
    assert "/api/health" in paths
    assert not any(path.startswith("/api/" + "v1/") for path in paths)
    with TestClient(app) as client:
        assert client.get("/api/pools").status_code == 401
        assert client.get("/api/" + "v1/pools").status_code == 404


def test_finance_module_registers_existing_routes_from_this_project():
    """资金域从本项目 finance 加载，避免同机其他项目的同名包被误用。"""
    from importlib import import_module
    from importlib.util import find_spec
    from pathlib import Path
    from _repo import BACKEND_DIR

    spec = find_spec("app.finance")
    assert spec is not None and spec.origin is not None
    assert Path(spec.origin).resolve() == BACKEND_DIR / "app/finance/__init__.py"
    router = import_module("app.finance.router").router
    paths = {route.path for route in router.routes}
    assert {"/pools/balances", "/cashflows", "/deposits", "/reconciliations"} <= paths


def test_every_json_api_route_declares_response_model(app):
    public_routes = 0
    for route in app.routes:
        methods = getattr(route, "methods", set())
        if not methods or not route.path.startswith("/api"):
            continue
        for method in methods:
            if method == "HEAD":
                continue
            public_routes += 1
            if (method, route.path) in NON_JSON_ROUTES:
                continue
            # 204 No Content 按 HTTP 契约本就无响应体，response_model=None 是正确写法。
            # 不再逐条登记豁免——手工清单会随新增 204 端点持续漏配（2026-11-29 实测）。
            if getattr(route, "status_code", None) == 204:
                continue
            assert route.response_model is not None, (
                f"{method} {route.path} must publish a response model"
            )
            assert route.response_model is not Any, (
                f"{method} {route.path} must not use Any as its response model"
            )

    assert public_routes > 0


def test_ledger_export_requires_explicit_mode(app):
    schema = app.openapi()
    for path in (
        "/api/orders/export.csv", "/api/orders/export.xlsx",
        "/api/stocks/inventory/ledger/export.csv", "/api/stocks/inventory/ledger/export.xlsx",
    ):
        mode = next(param for param in schema["paths"][path]["get"]["parameters"] if param["name"] == "mode")
        assert mode["required"], path


def test_inventory_export_modes_match_formats(app):
    paths = app.openapi()["paths"]
    for extension, expected in (("csv", {"full", "visible"}), ("xlsx", {"full"})):
        params = paths[f"/api/stocks/inventory/ledger/export.{extension}"]["get"]["parameters"]
        mode = next(param for param in params if param["name"] == "mode")
        assert set(mode["schema"]["enum"]) == expected


def test_finance_lists_only_expose_paged_get(app):
    paths = app.openapi()["paths"]
    for path in ("/api/deposits", "/api/reconciliations"):
        assert "get" not in paths[path]
        assert "post" in paths[path]
        assert "get" in paths[f"{path}/page"]


def test_customer_lists_only_expose_paged_get(app):
    paths = app.openapi()["paths"]
    for path in ("/api/leads", "/api/counterparties"):
        assert "get" not in paths[path]
        assert "post" in paths[path]
        assert "get" in paths[f"{path}/page"]
