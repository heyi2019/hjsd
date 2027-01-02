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
        ("GET", "/api/attachments/{attachment_id}/thumbnail"),  # image/jpeg
        ("GET", "/api/wechat/messages/{message_id}/voice"),
        ("GET", "/api/wechat/messages/{message_id}/image"),
        ("GET", "/api/wechat/messages/{message_id}/voice/download"),
        ("GET", "/api/wechat/messages/{message_id}/image/download"),
        ("GET", "/api/ai-finder/image"),
        ("GET", "/api/workbench/day-schedule/images/{period}/{digest}"),
        ("GET", "/api/workbench/login-background/images/{period}/{digest}"),
        ("GET", "/api/settings/branding/logo/{digest}"),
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


def test_startup_heap_keeps_runtime_gc_and_restores_owner(monkeypatch):
    """服务退出时恢复永久代，不解冻宿主已有对象。"""
    import gc
    from types import SimpleNamespace
    from app import main

    calls = []
    heap = SimpleNamespace(get_freeze_count=lambda: 0, collect=lambda: calls.append("collect"),
                           freeze=lambda: calls.append("freeze"), unfreeze=lambda: calls.append("unfreeze"))
    monkeypatch.setattr(main, "gc", heap)
    monkeypatch.setattr(main, "configure_mappers", lambda: calls.append("mappers"))
    enabled = gc.isenabled()
    with main.startup_heap():
        assert calls == ["mappers", "collect", "freeze"]
        assert gc.isenabled() == enabled
    assert calls == ["mappers", "collect", "freeze", "unfreeze"]
    heap.get_freeze_count = lambda: 1
    with main.startup_heap():
        pass
    assert len(calls) == 4


def test_api_routes_use_unversioned_prefix(app):
    from fastapi.testclient import TestClient
    from app.main import app as entrypoint

    assert any(getattr(route, "path", "") == "/api/health" for route in entrypoint.routes)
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
    """订单与库存台账导出必须声明模式，库存可用模式随文件格式变化。"""
    paths = app.openapi()["paths"]
    for path in (
        "/api/orders/export.csv", "/api/orders/export.xlsx",
        "/api/stocks/inventory/ledger/export.csv", "/api/stocks/inventory/ledger/export.xlsx",
    ):
        parameters = paths[path]["get"]["parameters"]
        mode = next(param for param in parameters if param["name"] == "mode")
        assert mode["required"], path
        if "/inventory/" in path:
            expected = {"full", "visible"} if path.endswith(".csv") else {"full"}
            assert set(mode["schema"]["enum"]) == expected, path


def test_resource_lists_only_expose_paged_get(app):
    """同一 OpenAPI 快照中逐项核对资金与客户四个资源的分页契约。"""
    paths = app.openapi()["paths"]
    for path in ("/api/deposits", "/api/reconciliations", "/api/leads", "/api/counterparties"):
        assert "get" not in paths[path], path
        assert "post" in paths[path], path
        assert "get" in paths[f"{path}/page"], path


def test_permission_catalog_and_presets_match_client():
    """核对权限码、中文标签、分组、页面动作、必选依赖和预设角色。"""
    from pathlib import Path
    import re
    from app.core.security import ALL_PERMISSIONS, ROLE_PERMISSIONS

    shared = Path(__file__).resolve().parents[5] / "frontend/src/shared"
    session = (shared / "state/session.tsx").read_text(encoding="utf-8")
    labels = (shared / "lib/labels.ts").read_text(encoding="utf-8")
    catalog = session.split("export const ALL_PERMISSIONS = [", 1)[1].split("] as const", 1)[0]
    codes = re.findall(r'"([^"]+)"', catalog)
    assert len(codes) == len(set(codes))
    assert set(codes) == ALL_PERMISSIONS
    names = labels.split("export const PERMISSION_LABEL:", 1)[1].split("\n};", 1)[0]
    label_codes = re.findall(r'"([^"]+)":\s*"[^"]+"', names)
    assert sorted(label_codes) == sorted(codes)
    _check_role_editor(shared.parent / "settings", codes)
    presets = session.split("export const ROLE_PERMISSIONS:", 1)[1].split("\n};", 1)[0]
    roles = {key.upper(): set(re.findall(r'"([^"]+)"', body))
             for key, body in re.findall(r'\b(\w+):\s*\[(.*?)\]', presets, re.S)}
    assert re.search(r'custom_super_admin:\s*\[\.\.\.ALL_PERMISSIONS\]', presets)
    roles["CUSTOM_SUPER_ADMIN"] = set(codes)
    excluded = re.search(r'admin:\s*ALL_PERMISSIONS\.filter\((.*?)\)', presets)
    assert excluded
    roles["ADMIN"] = set(codes) - set(re.findall(r'code !== "([^"]+)"', excluded[1]))
    assert roles == ROLE_PERMISSIONS


def _check_role_editor(settings, codes):
    import re
    from app.core.errors import Validation
    from app.settings.users.roles.authorization import validate_role
    from app.settings.users.roles.schemas import RoleInput

    groups = (settings / "shared/permissionGroups.ts").read_text(encoding="utf-8")
    grouped = [code for block in re.findall(r'codes:\s*\[([^]]*)\]', groups)
               for code in re.findall(r'"([^"]+)"', block)]
    assert sorted(grouped) == sorted(codes), "权限必须恰好归入一组"
    pages = (settings / "users/roles/rolePagePermissions.ts").read_text(encoding="utf-8")
    actions = re.findall(r'actions:\s*\{([^}]*)\}', pages)
    displayed = {code for action in actions for block in re.findall(r'\[([^]]*)\]', action)
                 for code in re.findall(r'"([^"]+)"', block)}
    assert displayed == set(codes), "同一权限可用于多个页面，但不可遗漏或引用退役码"

    source = (settings / "users/shared/permissionDependencies.ts").read_text(encoding="utf-8")
    pairs = re.findall(r'\[\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\]', source)
    assert len(pairs) == len(set(pairs))
    assert all(a in codes and b in codes and a != b for a, b in pairs)
    # 逐项比较选择一个权限后的最小集合，包含传递依赖，不把界面建议当作必选项。
    for code in codes:
        grants = [code]
        for grant in grants:
            grants.extend(b for a, b in pairs if a == grant and b not in grants)
        validate_role(RoleInput(name="契约检查", permissions=grants))
        for required in grants[1:]:
            try:
                validate_role(RoleInput(name="契约检查", permissions=[c for c in grants if c != required]))
            except Validation:
                continue
            raise AssertionError(f"{code} 的前端必选依赖 {required} 未被后端要求")
