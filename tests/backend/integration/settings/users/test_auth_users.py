"""AUTH-01 auth 路由契约测试：登录 / 改密 / 登出 / 用户管理 / 团队管理。

覆盖策略：
- 登录链路用「POST /users 建号 → POST /auth/login 换 token → Bearer 调后续端点」全链路；
- 权限分支用 `X-Dev-User` 切换 dev 身份（admin 恒过、viewer 必 403）；
- 数据隔离沿用 tests/backend/conftest.py 的「跑完清库」策略，不跨用例泄漏。
"""
from __future__ import annotations

from datetime import date

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select
from app.settings.users.members import writes as service
from app.core.errors import Validation
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.trade_models.order import Order
from app.domain.users import User

def _create_user(client: TestClient, *, username: str = "alice", password: str = "password123",
                 role: str = "VIEWER") -> dict:
    response = client.post(
        "/api/users",
        json={
            "username": username,
            "display_name": "测试用户",
            "password": password,
            "role": role,
        },
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 201, response.text
    return response.json()

def _login(client: TestClient, username: str, password: str) -> str:
    response = client.post(
        "/api/auth/login",
        json={"username": username, "password": password},
    )
    assert response.status_code == 200, response.text
    return response.json()["access_token"]


def test_order_action_permissions_apply_to_existing_session(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    _create_user(client, username="order-permissions", role="OPERATOR")
    token = _login(client, "order-permissions", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"},
                          json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    endpoint = "/api/orders/999999/profit-allocations"
    base = ["order.read", "order.create", "order.update", "order.event.post"]

    def configure(*codes):
        response = client.put("/api/roles/OPERATOR", headers=admin, json={
            "name": "业务经办人", "permissions": base + list(codes),
        })
        assert response.status_code == 200, response.text
        assert set(client.get("/api/auth/me", headers=auth).json()["permissions"]) == set(base + list(codes))

    # 未授权时在读取订单前终止，即使持有配置全局规则的权限也不能写单。
    configure("policy.manage")
    assert client.get(endpoint, headers=auth).status_code == 403
    assert client.put(endpoint, headers=auth, json={"items": []}).status_code == 403
    configure("order.allocation.read")
    assert client.get(endpoint, headers=auth).status_code == 404
    assert client.put(endpoint, headers=auth, json={"items": []}).status_code == 403
    configure("order.allocation.read", "order.allocation.manage", "order.sale", "order.cancel")
    assert client.get("/api/profit-allocation/rules", headers=auth).status_code == 403
    configure()
    assert client.get(endpoint, headers=auth).status_code == 403
    assert client.get("/api/notifications/pending-order", headers=auth).status_code == 403
    assert client.get("/api/notifications/profit-details?ids=1", headers=auth).status_code == 403
    configure("notification.read", "notification.profit")
    assert client.get("/api/notifications/profit-details?ids=1", headers=auth).json() == []
    assert client.post("/api/orders/999999/stock-sale", headers={**auth, "Idempotency-Key": "no-sale"},
                       json={"amount": "100", "occurred_on": "2026-10-17", "pool_id": 1}).status_code == 403
    assert client.post("/api/orders/999999/cancel", headers=auth, json={"reason": "不可取消"}).status_code == 403
    sale = client.post("/api/installments/stock-sale", headers={**auth, "Idempotency-Key": "no-installment-sale"},
                       json={"order_id": 999999, "periods": 1, "paid_on": "2026-10-17", "first_due_on": "2026-11-17"})
    assert sale.status_code == 403, sale.text
    for action in ("cancel", "order-cancel"):
        denied = client.post(f"/api/installments/999999/{action}", headers={**auth, "Idempotency-Key": f"deny-{action}"},
                             json={"cancelled_on": "2026-10-17", "refund_amount": "0"})
        assert denied.status_code == 403, denied.text
    for event in ("SELL", "CANCEL"):
        result = client.post("/api/orders/999999/events", headers={**auth, "Idempotency-Key": f"denied-{event}"},
                             json={"event_type": event, "amount": "10", "occurred_on": "2026-10-17",
                                   "operator_user_ids": [1], "pool_id": 1, "reason": "撤权验证", "offset_event_id": 1})
        assert result.status_code == 403, result.text


def test_finance_action_permissions_apply_to_existing_session(seeded_client: TestClient):
    client = seeded_client
    admin = {"X-Dev-User": "admin"}
    user = _create_user(client, username="fund-permissions", role="FINANCE")
    pool = client.post("/api/pools", headers=admin, json={"name": "资金权限验证"}).json()["id"]
    assigned = client.patch(f"/api/users/{user['id']}", headers=admin, json={"pool_ids": [pool]})
    assert assigned.status_code == 200, assigned.text
    token = _login(client, "fund-permissions", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"},
                          json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}", "Idempotency-Key": "fund-grant"}
    cash = {"pool_id": pool, "occurred_on": "2026-10-17", "direction": "IN", "amount": "25",
            "ledger_type": "STUDIO", "category": "其他收入", "operator_user_ids": [user["id"]]}
    recon = {"pool_id": pool, "reconciled_on": "2026-10-17", "statement_balance": "30",
             "expected_system_balance": "25", "reason": "实盘", "operator_user_ids": [user["id"]]}

    def configure(*codes):
        response = client.put("/api/roles/FINANCE", headers=admin, json={
            "name": "资金经办人", "permissions": ["finance.read", *codes],
        })
        assert response.status_code == 200, response.text
        assert set(client.get("/api/auth/me", headers=auth).json()["permissions"]) == {"finance.read", *codes}

    configure("deposit.post", "payroll.read", "payroll.read.all", "payroll.manage")
    # 老权限不能越权操作其他业务。鉴权失败先于单据查询、参数校验和幂等回放。
    for method, path in [
        ("POST", "cashflows"), ("POST", "cashflows/confirmation"), ("PUT", "cashflows/99"),
        ("DELETE", "cashflows/99"), ("PUT", "deposits/99"), ("PATCH", "deposits/99/counterparty"),
        ("POST", "deposits/99/returns"), ("POST", "deposits/99/losses"),
        ("POST", "deposits/99/returns/confirmation"), ("POST", "deposits/99/losses/confirmation"),
        ("POST", "reconciliations"), ("POST", "reconciliations/99/resolve"),
        ("GET", "reconciliations/99/calibration-preview"), ("POST", "reconciliations/99/calibrate"),
        ("POST", "reconciliations/99/corrections"), ("POST", "transfers"),
        ("POST", "payroll/periods/2026-10/employees/99/settle"),
        ("POST", "payroll/periods/2026-10/employees/99/payments"),
    ]:
        result = client.request(method, f"/api/{path}", headers=auth, json={})
        assert result.status_code == 403, (path, result.text)

    configure("studio.create")
    created = client.post("/api/cashflows", headers=auth, json=cash)
    assert created.status_code == 201, created.text
    assert client.post("/api/cashflows", headers=auth, json=cash).json()["id"] == created.json()["id"]
    other = {**auth, "Idempotency-Key": "fund-wrong-ledger"}
    assert client.post("/api/cashflows", headers=other, json={**cash, "ledger_type": "BUSINESS"}).status_code == 403
    path = f"/api/cashflows/{created.json()['id']}"
    assert client.put(path, headers=auth, json=cash).status_code == 403
    configure("studio.update")
    assert client.post("/api/cashflows", headers=auth, json=cash).status_code == 403
    assert client.post("/api/cashflows/confirmation", headers=auth, json=cash).status_code == 403
    edited = client.put(path, headers=auth, json={**cash, "note": "仅修改备注"})
    assert edited.status_code == 200, edited.text
    assert client.request("DELETE", path, headers=auth, json={}).status_code == 403
    configure("reconciliation.create")
    assert client.post("/api/reconciliations", headers=auth, json={**recon, "adjust_balance": True}).status_code == 403
    recorded = client.post("/api/reconciliations", headers=auth, json=recon)
    assert recorded.status_code == 201, recorded.text
    base = f"/api/reconciliations/{recorded.json()['id']}"
    assert client.post(f"{base}/resolve", headers=auth, json={"reason": "核销"}).status_code == 403
    assert client.get(f"{base}/calibration-preview", headers=auth).status_code == 403
    configure("reconciliation.read", "reconciliation.calibrate")
    assert client.post("/api/reconciliations", headers=auth, json=recon).status_code == 403
    assert client.get(f"{base}/calibration-preview", headers=auth).status_code == 200
    assert client.post(f"{base}/corrections", headers=auth, json={}).status_code == 403
    configure("reconciliation.resolve")
    resolved = client.post(f"{base}/resolve", headers=auth, json={"reason": "核对完成", "operator_user_ids": [user["id"]]})
    assert resolved.status_code == 200, resolved.text
    configure("studio.delete")
    snapshot = {key: cash[key] for key in ("amount", "pool_id", "direction", "occurred_on")}
    deleted = client.request("DELETE", path, headers=auth, json={"expected": snapshot, "expected_revision": edited.json()["revision"]})
    assert deleted.status_code == 204, deleted.text

    configure("deposit.post")
    draft = {"amount": "15", "pool_id": pool, "paid_on": "2026-10-17", "operator_user_ids": [user["id"]]}
    deposit = client.post("/api/deposits", headers=auth, json=draft)
    assert deposit.status_code == 201, deposit.text
    path = f"/api/deposits/{deposit.json()['id']}"
    configure("deposit.update")
    edited = client.put(path, headers=auth, json={**draft, "amount": "20"})
    assert edited.status_code == 200, edited.text
    assert client.post(path + "/returns", headers=auth, json={}).status_code == 403
    configure("deposit.release")
    release = {"released_on": "2026-10-18", "amount": "17", "operator_user_ids": [user["id"]]}
    released = client.post(path + "/returns", headers=auth, json=release)
    assert released.status_code == 200 and released.json()["remaining_amount"] == "3.00", released.text
    assert client.post(path + "/losses", headers=auth, json={}).status_code == 403
    configure("deposit.loss")
    assert client.post(path + "/returns/confirmation", headers=auth, json=release).status_code == 403
    loss = client.post(path + "/losses", headers=auth, json={
        "amount": "3", "lost_on": "2026-10-19", "category": "押金扣减", "reason": "平台扣款",
        "operator_user_ids": [user["id"]],
    })
    assert loss.status_code == 200, loss.text
    configure("payroll.read", "payroll.confirm", "payroll.pay")
    payroll = f"/api/payroll/periods/2026-10-16/employees/{user['id']}"
    assert client.post(payroll + "/settle", headers=auth).status_code == 403
    assert client.post(payroll + "/payments", headers=auth, json={}).status_code == 403


def test_pool_scope_update_applies_to_existing_session(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    pools = [client.post("/api/pools", headers=admin, json={"name": name})
             for name in ("已授权账户", "未授权账户")]
    assert all(pool.status_code == 201 for pool in pools), [pool.text for pool in pools]
    pool_id = pools[0].json()["id"]
    user = _create_user(client, username="pool-scope-user", role="OPERATOR")
    token = _login(client, "pool-scope-user", "password123")
    changed = client.post(
        "/api/auth/change-password", headers={"Authorization": f"Bearer {token}"},
        json={"old_password": "password123", "new_password": "password456"},
    )
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    before = client.get("/api/pools", headers=auth)
    assert before.status_code == 200 and before.json() == []
    updated = client.patch(
        f"/api/users/{user['id']}", headers=admin,
        json={"owner_scope": "TEAM", "pool_ids": [pool_id], "team_ids": []},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["pool_ids"] == [pool_id]
    after = client.get("/api/pools", headers=auth)
    assert after.status_code == 200, after.text
    assert [pool["id"] for pool in after.json()] == [pool_id]



def test_custom_role_permissions_take_effect_for_assigned_user(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "客户查看", "permissions": ["customer.read"]})
    assert role.status_code == 201, role.text
    created = client.post("/api/users", headers=admin, json={
        "username": "custom-role-user", "display_name": "自定义角色用户",
        "password": "password123", "role": role.json()["code"],
    })
    assert created.status_code == 201, created.text
    token = _login(client, "custom-role-user", "password123")
    auth = {"Authorization": f"Bearer {token}"}
    changed = client.post("/api/auth/change-password", headers=auth, json={
        "old_password": "password123", "new_password": "password456",
    })
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert client.get("/api/auth/me", headers=auth).json()["permissions"] == ["customer.read"]
    assert client.get("/api/customers", headers=auth).status_code == 200
    assert client.post("/api/customers", headers=auth, json={"display_name": "无权创建"}).status_code == 403
    updated = client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={"name": "客户查看", "permissions": []})
    assert updated.status_code == 200, updated.text
    assert client.get("/api/customers", headers=auth).status_code == 403

def test_custom_roles_reject_unknown_permissions_and_non_admin(client: TestClient):
    body = {"name": "测试角色", "permissions": ["unknown.permission"]}
    assert client.post("/api/roles", headers={"X-Dev-User": "admin"}, json=body).status_code == 422
    assert client.post("/api/roles", headers={"X-Dev-User": "operator"}, json={"name": "越权", "permissions": []}).status_code == 403

def test_empty_custom_role_cannot_read_or_write_business_data(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "空白角色", "permissions": []})
    assert role.status_code == 201, role.text
    created = client.post("/api/users", headers=admin, json={
        "username": "empty-role-user", "display_name": "空白角色用户", "password": "password123",
        "role": role.json()["code"], "owner_scope": "ALL",
    })
    assert created.status_code == 201, created.text
    token = _login(client, "empty-role-user", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"}, json={
        "old_password": "password123", "new_password": "password456",
    })
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    for path in ("/api/orders", "/api/customers", "/api/cashflows", "/api/reports/monthly-pnl", "/api/roles"):
        assert client.get(path, headers=auth).status_code == 403, path
    assert client.post("/api/users", headers=auth, json={"username": "denied", "display_name": "无权", "password": "password123"}).status_code == 403
    summary = client.get("/api/workbench/summary", headers=auth)
    assert summary.status_code == 200, summary.text
    assert all(summary.json()[key] is None for key in ("orders", "personal_orders", "personal_customers", "personal_earnings", "inventory", "installments"))

def test_report_export_role_also_requires_report_read(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "仅导出", "permissions": ["report.export"]})
    assert role.status_code == 201, role.text
    created = client.post("/api/users", headers=admin, json={
        "username": "export-only", "display_name": "导出测试", "password": "password123",
        "role": role.json()["code"], "owner_scope": "ALL",
    })
    assert created.status_code == 201, created.text
    token = _login(client, "export-only", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"}, json={
        "old_password": "password123", "new_password": "password456",
    })
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert client.get("/api/reports/order-profit/export.csv", headers=auth).status_code == 403
    for path in ("/api/orders/export.csv?mode=visible", "/api/stocks/export.csv", "/api/stocks/inventory/ledger/export.csv?mode=visible"):
        assert client.get(path, headers=auth).status_code == 403, path
    order_export_role = client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={
        "name": "订单导出", "permissions": ["order.read", "order.export", "inventory.read", "inventory.export"],
    })
    assert order_export_role.status_code == 200, order_export_role.text
    assert client.get("/api/orders/export.csv?mode=visible", headers=auth).status_code == 200
    assert client.get("/api/stocks/inventory/ledger/export.csv?mode=visible", headers=auth).status_code == 200
    updated = client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={
        "name": "报表导出", "permissions": ["report.export", "report.read"],
    })
    assert updated.status_code == 200, updated.text
    assert client.get("/api/reports/order-profit", headers=auth).status_code == 403
    assert client.get("/api/reports/order-profit/export.csv", headers=auth).status_code == 403
    assert client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={
        "name": "报表导出", "permissions": ["report.export", "report.read", "finance.read"],
    }).status_code == 200
    assert client.get("/api/reports/order-profit/export.csv", headers=auth).status_code == 403
    assert client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={
        "name": "订单利润导出", "permissions": ["report.profit.read", "report.profit.export", "finance.read"],
    }).status_code == 200
    assert client.get("/api/reports/order-profit/export.csv", headers=auth).status_code == 200

def test_custom_role_can_control_installment_and_cashflow_exports_independently(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "查看资金", "permissions": ["cashflow.read", "installment.read"]})
    assert role.status_code == 201, role.text
    created = client.post("/api/users", headers=admin, json={"username": "read-only-export", "display_name": "只读测试", "password": "password123", "role": role.json()["code"], "owner_scope": "ALL"})
    assert created.status_code == 201, created.text
    token = _login(client, "read-only-export", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"}, json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert client.get("/api/installments", headers=auth).status_code == 200
    assert client.get("/api/cashflows", headers=auth).status_code == 200
    for path in ("/api/installments/export.csv", "/api/installments/export.xlsx", "/api/cashflows/export.csv"):
        assert client.get(path, headers=auth).status_code == 403, path
    export_only = client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={"name": "仅导出资金", "permissions": ["installment.export", "cashflow.export"]})
    assert export_only.status_code == 200, export_only.text
    for path in ("/api/installments/export.csv", "/api/installments/export.xlsx", "/api/cashflows/export.csv"):
        assert client.get(path, headers=auth).status_code == 403, path
    updated = client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={"name": "可导出资金", "permissions": ["cashflow.read", "installment.read", "installment.export", "cashflow.export"]})
    assert updated.status_code == 200, updated.text
    for path in ("/api/installments/export.csv", "/api/installments/export.xlsx", "/api/cashflows/export.csv"):
        assert client.get(path, headers=auth).status_code == 200, path

def test_builtin_roles_keep_existing_export_capabilities(client: TestClient):
    response = client.get("/api/roles", headers={"X-Dev-User": "admin"})
    assert response.status_code == 200
    roles = {item["code"]: set(item["permissions"]) for item in response.json() if item["system"]}
    assert set(roles) == {"CUSTOM_SUPER_ADMIN", "ADMIN", "OPERATOR", "FINANCE", "AUDITOR", "VIEWER", "EMPLOYEE"}
    assert all({"installment.export", "cashflow.export"} <= permissions for permissions in roles.values())

def test_system_role_can_be_edited_and_applies_to_existing_session(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    created = _create_user(client, username="system-role-user", role="OPERATOR")
    assert created["role"] == "OPERATOR"
    role_list = client.get("/api/roles", headers=admin).json()
    assert next(item for item in role_list if item["code"] == "OPERATOR")["user_count"] == 1
    token = _login(client, "system-role-user", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"}, json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert client.get("/api/customers", headers=auth).status_code == 200
    updated = client.put("/api/roles/OPERATOR", headers=admin, json={"name": "业务人员", "permissions": []})
    assert updated.status_code == 200, updated.text
    assert client.get("/api/customers", headers=auth).status_code == 403
    assert client.get("/api/auth/me", headers=auth).json()["role_name"] == "业务人员"
    assert client.get("/api/customers", headers={"X-Dev-User": "operator"}).status_code == 403
    assert client.put("/api/roles/ADMIN", headers=admin, json={"name": "管理员", "permissions": []}).status_code == 422
    assert client.patch("/api/roles/OPERATOR/status", headers=admin, json={"is_active": False}).status_code == 200
    assert client.get("/api/auth/me", headers=auth).status_code == 401
    assert client.patch("/api/roles/OPERATOR/status", headers=admin, json={"is_active": True}).status_code == 200
    assert client.get("/api/auth/me", headers=auth).json()["permissions"] == []
    login = client.post("/api/auth/login", json={"username": "system-role-user", "password": "password456"})
    assert login.status_code == 200, login.text
    assert login.json()["user"]["role_name"] == "业务人员"
    relogged = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert client.get("/api/auth/me", headers=relogged).json()["role_name"] == "业务人员"
    assert client.delete("/api/roles/OPERATOR", headers=admin).status_code == 422


def test_unused_system_role_can_be_deleted_and_cannot_be_assigned(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    assert client.delete("/api/roles/OPERATOR", headers=admin).status_code == 200
    assert "OPERATOR" not in [item["code"] for item in client.get("/api/roles", headers=admin).json()]
    attempt = client.post("/api/users", headers=admin, json={"username": "deleted-role", "display_name": "测试", "password": "password123", "role": "OPERATOR"})
    assert attempt.status_code == 422
    assert client.get("/api/customers", headers={"X-Dev-User": "operator"}).status_code == 401
    assert client.post("/api/roles", headers=admin, json={"name": "业务经办人", "permissions": []}).status_code == 201
    assert client.delete("/api/roles/ADMIN", headers=admin).status_code == 422

def test_role_names_cannot_duplicate_an_existing_display_name(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    assert next(item for item in client.get("/api/roles", headers=admin).json() if item["code"] == "FINANCE")["name"] == "财务"
    assert client.post("/api/roles", headers=admin, json={"name": "财务", "permissions": []}).status_code == 422
    created = client.post("/api/roles", headers=admin, json={"name": "业务助理", "permissions": []})
    assert created.status_code == 201, created.text
    assert client.put("/api/roles/OPERATOR", headers=admin, json={"name": "业务助理", "permissions": []}).status_code == 422
    assert client.post("/api/roles", headers=admin, json={"name": " 业务助理 ", "permissions": []}).status_code == 422
    assert client.delete(f"/api/roles/{created.json()['code']}", headers=admin).status_code == 200
    assert client.post("/api/roles", headers=admin, json={"name": "业务助理", "permissions": []}).status_code == 201

def test_role_lifecycle_audit_is_queryable_by_role_and_action(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "审计角色", "permissions": []}).json()
    code = role["code"]
    assert client.put(f"/api/roles/{code}", headers=admin, json={"name": "审计角色新名", "permissions": ["customer.read"]}).status_code == 200
    assert client.patch(f"/api/roles/{code}/status", headers=admin, json={"is_active": False}).status_code == 200
    assert client.delete(f"/api/roles/{code}", headers=admin).status_code == 200
    response = client.get("/api/audit-logs", headers=admin, params={"entity_type": "role", "entity_id": code})
    assert response.status_code == 200, response.text
    items = response.json()["items"]
    assert {item["action"] for item in items} == {"ROLE_CREATE", "ROLE_UPDATE", "ROLE_STATUS_CHANGE", "ROLE_DELETE"}
    update = next(item for item in items if item["action"] == "ROLE_UPDATE")
    assert update["before"]["name"] == "审计角色"
    assert update["after"]["name"] == "审计角色新名"
    filtered = client.get("/api/audit-logs", headers=admin, params={"entity_type": "role", "entity_id": code, "action": "ROLE_DELETE"})
    assert filtered.status_code == 200
    assert [item["action"] for item in filtered.json()["items"]] == ["ROLE_DELETE"]

def test_role_disable_blocks_login_assignment_and_delete_until_unassigned(client: TestClient, db):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "待停用", "permissions": ["customer.read"]}).json()
    created = client.post("/api/users", headers=admin, json={"username": "disabled-role-user", "display_name": "测试", "password": "password123", "role": role["code"]})
    assert created.status_code == 201, created.text
    token = _login(client, "disabled-role-user", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"}, json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    assert client.patch(f"/api/roles/{role['code']}/status", headers=admin, json={"is_active": False}).status_code == 200
    assert client.get("/api/customers", headers=auth).status_code == 401
    assert client.post("/api/auth/login", json={"username": "disabled-role-user", "password": "password456"}).status_code == 401
    assert client.post("/api/users", headers=admin, json={"username": "cannot-assign", "display_name": "测试", "password": "password123", "role": role["code"]}).status_code == 422
    assert client.delete(f"/api/roles/{role['code']}", headers=admin).status_code == 422
    assert client.patch(f"/api/users/{created.json()['id']}", headers=admin, json={"role": "VIEWER"}).status_code == 200
    assert client.delete(f"/api/roles/{role['code']}", headers=admin).status_code == 200
    assert client.patch("/api/roles/ADMIN/status", headers=admin, json={"is_active": False}).status_code == 422
    actions = set(db.scalars(select(AuditLog.action).where(AuditLog.entity_type == "role", AuditLog.entity_id == role["code"])))
    assert {AuditAction.ROLE_CREATE.value, AuditAction.ROLE_STATUS_CHANGE.value, AuditAction.ROLE_DELETE.value} <= actions

def test_create_user_blank_display_name_rejected(client: TestClient):
    response = client.post(
        "/api/users",
        json={
            "username": "blank-name",
            "display_name": "   ",
            "password": "password123",
        },
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "显示名称不能为空"

def test_create_user_duplicate_username(client: TestClient):
    _create_user(client)
    response = client.post(
        "/api/users",
        json={
            "username": "alice",
            "display_name": "另一个 Alice",
            "password": "password123",
        },
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 409

def test_create_user_rejects_unknown_pool_and_team_ids(client: TestClient):
    """新建用户必须指出不存在的团队或资金账户。"""
    for field in ("pool_ids", "team_ids"):
        response = client.post(
            "/api/users", headers={"X-Dev-User": "admin"},
            json={"username": "pool-user", "display_name": "授权用户", "password": "password123", field: [999]},
        )
        assert response.status_code == 422, response.text
        assert response.json()["details"][field] == [999]
    created = _create_user(client)
    response = client.patch(f"/api/users/{created['id']}", json={"team_ids": [777]}, headers={"X-Dev-User": "admin"})
    assert response.status_code == 422
    assert response.json()["details"]["team_ids"] == [777]

def test_create_user_with_existing_team_ids(client: TestClient):
    team = client.post(
        "/api/teams",
        json={"name": "一组", "member_limit": 1},
        headers={"X-Dev-User": "admin"},
    )
    assert team.status_code == 201, team.text
    created = client.post(
        "/api/users",
        json={
            "username": "dave",
            "display_name": "Dave",
            "password": "password123",
            "team_ids": [team.json()["id"]],
        },
        headers={"X-Dev-User": "admin"},
    )
    assert created.status_code == 201, created.text
    assert created.json()["team_ids"] == [team.json()["id"]]

    admin = {"X-Dev-User": "admin"}
    assert client.get("/api/teams", headers=admin).json()[0]["member_count"] == 1
    blocked = client.post("/api/users", headers=admin, json={
        "username": "dave2", "display_name": "Dave2", "password": "password123", "team_ids": [team.json()["id"]],
    })
    assert blocked.status_code == 422 and "上限" in blocked.json()["message"]


def test_create_user_non_admin_forbidden(client: TestClient):
    response = client.post(
        "/api/users",
        json={
            "username": "eve",
            "display_name": "Eve",
            "password": "password123",
        },
        headers={"X-Dev-User": "operator"},
    )
    assert response.status_code == 403

def test_update_user_not_found(client: TestClient):
    response = client.patch(
        "/api/users/999",
        json={"display_name": "无人"},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "用户不存在"

def test_update_user_rejects_invalid_role_scope_and_blank_name(client: TestClient):
    """更新账号拒绝非法角色、范围及空白名称。"""
    created = _create_user(client)
    for field, value, message in (
        ("role", "KING", "无效角色"), ("owner_scope", "PUBLIC", "无效数据范围"),
        ("display_name", "   ", "显示名称不能为空"),
    ):
        response = client.patch(f"/api/users/{created['id']}", json={field: value}, headers={"X-Dev-User": "admin"})
        assert response.status_code == 422, response.text
        assert response.json()["message"] == message

def test_update_user_success(client: TestClient):
    created = _create_user(client)
    response = client.patch(
        f"/api/users/{created['id']}",
        json={"display_name": "Alice Wang", "phone": "13800000000", "is_active": True},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["display_name"] == "Alice Wang"
    assert body["phone"] == "13800000000"

def test_user_phone_is_unique_and_creation_records_hired_on(client: TestClient):
    payload = {
        "username": "phone-owner",
        "display_name": "手机号用户",
        "password": "password123",
        "role": "OPERATOR",
        "phone": "13800001111",
    }
    created = client.post("/api/users", json=payload, headers={"X-Dev-User": "admin"})
    assert created.status_code == 201, created.text
    assert created.json()["hired_on"] == date.today().isoformat()

    duplicate = client.post(
        "/api/users",
        json={**payload, "username": "phone-owner-2", "display_name": "重复手机号"},
        headers={"X-Dev-User": "admin"},
    )
    assert duplicate.status_code == 409, duplicate.text
    assert "手机号已存在" in duplicate.json()["message"]

def test_user_phone_is_normalized_and_format_validated(client: TestClient):
    """设置-用户写入的手机号必须与免密登录读侧同一口径（归一化 + 11 位校验）。

    回归背景：手机号是手机号验证码 / 微信扫码登录的准入依据。写入侧若只 trim
    不校验，「+86 138-0000-0000」这类从通讯录复制的号码会原样落库，登录侧
    归一化后匹配不上，表现为「后台明明配了手机号，登录却说未开通」；而随便
    填的脏值（如 8 位）则永远不会生效，且没有任何报错。
    """
    created = client.post(
        "/api/users",
        json={
            "username": "phone-norm",
            "display_name": "通讯录复制",
            "password": "password123",
            "role": "OPERATOR",
            "phone": "+86 139-0000-2222",
        },
        headers={"X-Dev-User": "admin"},
    )
    assert created.status_code == 201, created.text
    assert created.json()["phone"] == "13900002222"

    bad = client.patch(
        f"/api/users/{created.json()['id']}",
        json={"phone": "1390000"},
        headers={"X-Dev-User": "admin"},
    )
    assert bad.status_code == 422, bad.text
    assert "手机号" in bad.json()["message"]

    cleared = client.patch(
        f"/api/users/{created.json()['id']}",
        json={"phone": "  "},
        headers={"X-Dev-User": "admin"},
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["phone"] is None

def test_user_service_rejects_unknown_and_immutable_fields(seeded_db):
    user = seeded_db.get(User, 1)
    assert user is not None
    with pytest.raises(Validation):
        service.update_user(
            seeded_db, user.id, changes={"unknown_field": "ignored"}, actor="pytest"
        )
    with pytest.raises(Validation):
        service.update_user(
            seeded_db, user.id, changes={"username": "changed"}, actor="pytest"
        )

def test_user_service_rejects_unhashable_role_and_scope(seeded_db):
    with pytest.raises(Validation, match="无效角色"):
        service.create_user(
            seeded_db,
            username="list-role",
            display_name="列表角色",
            password="password123",
            role=[],
            owner_scope="SELF",
            pool_ids=[],
            team_ids=[],
            phone=None,
            note=None,
            actor="pytest",
        )

    with pytest.raises(Validation, match="无效数据范围"):
        service.create_user(
            seeded_db,
            username="list-scope",
            display_name="列表范围",
            password="password123",
            role="VIEWER",
            owner_scope=[],
            pool_ids=[],
            team_ids=[],
            phone=None,
            note=None,
            actor="pytest",
        )

    user = seeded_db.get(User, 1)
    assert user is not None
    with pytest.raises(Validation, match="无效角色"):
        service.update_user(
            seeded_db, user.id, changes={"role": []}, actor="pytest"
        )
    with pytest.raises(Validation, match="无效数据范围"):
        service.update_user(
            seeded_db, user.id, changes={"owner_scope": []}, actor="pytest"
        )

def test_user_service_rejects_non_boolean_active_state(seeded_db):
    user = seeded_db.get(User, 1)
    assert user is not None

    with pytest.raises(Validation, match="启用状态必须为布尔值"):
        service.update_user(
            seeded_db, user.id, changes={"is_active": "false"}, actor="pytest"
        )

    seeded_db.commit()
    seeded_db.refresh(user)
    assert user.is_active is True

def test_user_deactivation_with_active_orders_requires_handover_or_retention_note(seeded_db):
    from app.business.orders.creation.create import create_order

    order = create_order(
        seeded_db, order_type="HS", trade_date=date.today(),
        form_extra={"business_responsible_ids": [1]}, actor="pytest",
    )

    with pytest.raises(Validation, match="转交或明确保留") as exc:
        service.update_user(
            seeded_db, 1, changes={"is_active": False}, actor="pytest"
        )

    assert exc.value.details["active_order_count"] == 1
    seeded_db.refresh(seeded_db.get(User, 1))
    assert seeded_db.get(User, 1).is_active is True
    assert seeded_db.get(Order, order.id).business_operator_ids[0] == 1

def test_user_deactivation_handover_moves_active_orders_and_records_audit(seeded_db):
    from app.business.orders.creation.create import create_order

    order = create_order(
        seeded_db, order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [1]}, actor="pytest",
    )
    before = set(seeded_db.scalars(select(AuditLog.id)))
    with pytest.raises(Validation, match="交接人和保留说明只能填写一项"):
        service.update_user(
            seeded_db, 1, actor="admin",
            changes={"is_active": False, "handover_user_id": 2, "handover_note": "保留原负责人"},
        )
    assert seeded_db.get(User, 1).is_active and order.business_operator_ids[0] == 1
    assert set(seeded_db.scalars(select(AuditLog.id))) == before

    updated = service.update_user(
        seeded_db,
        1,
        changes={"is_active": False, "handover_user_id": 2},
        actor="admin",
    )

    assert updated.is_active is False
    audit_ids = set(seeded_db.scalars(select(AuditLog.id)))
    for fields in ({"handover_user_id": 3}, {"handover_note": "改为保留"}, {"handover_user_id": None}):
        with pytest.raises(Validation, match="用户已停用"):
            service.update_user(seeded_db, 1, changes={"is_active": False, **fields}, actor="admin")
    seeded_db.expire_all()
    assert set(seeded_db.scalars(select(AuditLog.id))) == audit_ids
    assert updated.handover_note is None
    assert updated.handover_user_id == 2
    assert updated.deactivated_on == date.today()
    assert seeded_db.get(Order, order.id).business_operator_ids[0] == 2
    actions = {
        row.action for row in seeded_db.scalars(select(AuditLog)).all()
    }
    assert AuditAction.USER_DEACTIVATE.value in actions
    assert AuditAction.USER_HANDOVER.value in actions

def test_user_deactivation_releases_followups_in_memberships_with_separate_audits(seeded_db):
    """组织停用跨工作室员工时，各自退回待办并按原工作室记审计，同号需求不串档。"""
    from app.domain.parties import CustomerLead
    from app.domain.users import Team
    from app.shared.team_scope import bind_team, current_team

    teams = [Team(code=f"FOLLOW{i}", name=f"跟进工作室{i}") for i in range(3)]
    seeded_db.add_all(teams)
    seeded_db.flush()
    first, second, other = [team.id for team in teams]
    seeded_db.get(User, 9).team_ids = [first, second]
    seeded_db.get(User, 1).team_ids = [other]
    seeded_db.flush()
    for team_id in (first, second, other):
        bind_team(seeded_db, team_id, organization=True)
        seeded_db.add(CustomerLead(lead_no="REQ0001", followup_user_id=1 if team_id == other else 9,
                                   request_type="FIND_ACCOUNT", target="同编号需求"))
        seeded_db.flush()
    bind_team(seeded_db, first, organization=True)
    service.update_user(seeded_db, 9, changes={"is_active": False}, actor="admin")
    assert current_team(seeded_db) == first
    seeded_db.expire_all()
    for team_id in (first, second, other):
        bind_team(seeded_db, team_id, organization=True)
        lead = seeded_db.scalar(select(CustomerLead).where(CustomerLead.lead_no == "REQ0001"))
        assert lead.followup_user_id == (1 if team_id == other else None)
        audits = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "lead",
            AuditLog.entity_id == "REQ0001", AuditLog.action == "LEAD_UPDATE")).all()
        assert len(audits) == (0 if team_id == other else 1)
        assert all(row.team_id == team_id for row in audits)


def test_user_deactivation_releases_only_open_leads_and_preserves_schedule(seeded_db):
    """停用跟进人退回未分配，既有排期、数据归属、终态需求和历史跟进保持不变。"""
    from app.customers.leads.leads_writes import create_lead
    from app.customers.profiles.customer_ops.writes import create_customer

    customer = create_customer(seeded_db, display_name="跟进交接客户", actor="admin")
    rows = []
    for status in ("OPEN", "CLOSED", "CONVERTED"):
        row = create_lead(seeded_db, customer_id=customer.id, request_type="FIND_ACCOUNT",
                          target="跟进交接", actor="admin", owner_id=1)
        row.status = status
        row.followup_user_id = 9
        row.next_followup_date = date(2027, 1, 2)
        rows.append(row)
    seeded_db.flush()
    service.update_user(seeded_db, 9, changes={"is_active": False}, actor="admin")
    seeded_db.expire_all()
    assert [row.followup_user_id for row in rows] == [None, 9, 9]
    assert rows[0].owner_id == 1 and rows[0].next_followup_date == date(2027, 1, 2)
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "lead",
        AuditLog.entity_id == rows[0].lead_no, AuditLog.action == "LEAD_UPDATE"))
    assert audit.before_json["followup_user_id"] == 9 and audit.after_json["followup_user_id"] is None


def test_user_deactivation_rejects_inactive_handover_target(seeded_db):
    from app.business.orders.creation.create import create_order

    target = seeded_db.get(User, 2)
    target.is_active = False
    seeded_db.flush()
    create_order(
        seeded_db, order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [1]}, actor="pytest",
    )

    with pytest.raises(Validation, match="交接目标必须是启用用户"):
        service.update_user(
            seeded_db,
            1,
            changes={"is_active": False, "handover_user_id": 2},
            actor="admin",
        )

def test_user_service_validates_password_and_scope_id_shapes(seeded_db):
    with pytest.raises(Validation, match="密码至少需要 8 位"):
        service.create_user(
            seeded_db,
            username="short-password",
            display_name="短密码",
            password="short",
            role="VIEWER",
            owner_scope="SELF",
            pool_ids=[],
            team_ids=[],
            phone=None,
            note=None,
            actor="pytest",
        )

    with pytest.raises(Validation, match="资金账户 ID 必须为正整数"):
        service.create_user(
            seeded_db,
            username="bad-pool-id",
            display_name="坏池编号",
            password="password123",
            role="VIEWER",
            owner_scope="SELF",
            pool_ids=[True],
            team_ids=[],
            phone=None,
            note=None,
            actor="pytest",
        )


def test_employee_picker_and_studio_reads_are_scoped(seeded_client):
    employee = {"X-Dev-User": "employee"}
    response = seeded_client.get("/api/users/options", headers=employee)
    assert response.status_code == 200 and response.json()
    assert set(response.json()[0]) == {"id", "employee_code", "username", "display_name", "is_active"}
    assert seeded_client.get("/api/cashflows/studio-summary", headers=employee).status_code == 403
    assert seeded_client.get("/api/cashflows/export.csv?ledger_type=STUDIO", headers=employee).status_code == 403


def test_modal_permissions_are_independent_and_revoked_in_existing_session(seeded_client: TestClient):
    client = seeded_client
    admin = {"X-Dev-User": "admin"}
    operator = _create_user(client, username="modal-user", role="OPERATOR")
    assert client.patch(f"/api/users/{operator['id']}", headers=admin, json={"pool_ids": [1]}).status_code == 200
    auth = {"Authorization": "Bearer " + _login(client, "modal-user", "password123")}

    def configure(*codes):
        result = client.put("/api/roles/OPERATOR", headers=admin, json={"name": "弹窗经办", "permissions": list(codes)})
        assert result.status_code == 200, result.text
        assert set(client.get("/api/auth/me", headers=auth).json()["permissions"]) == set(codes)

    configure("order.create", "order.update", "customer.create", "customer.update", "deposit.update",
              "counterparty.manage", "option-set.manage", "field-definition.manage", "finance.read")
    password = client.post("/api/auth/change-password", headers=auth,
                           json={"old_password": "password123", "new_password": "newpassword45"})
    assert password.status_code == 200
    auth = {"Authorization": "Bearer " + password.json()["access_token"]}
    denied = [
        ("POST", "counterparties"), ("PATCH", "counterparties/9"), ("POST", "counterparties/9/merge"),
        ("POST", "leads"), ("PATCH", "leads/9"), ("POST", "leads/9/close"), ("POST", "leads/9/convert"),
        ("GET", "leads/9/order-options"), ("GET", "notifications/inbox"), ("POST", "notifications/read"),
        ("POST", "notifications/sync-reminders"), ("GET", "notifications/profit-details"), ("GET", "reports/commission?notification_id=1"),
        ("POST", "ai-finder/search"), ("PUT", "business-dictionary"), ("POST", "list-columns/ORDERS/custom"),
        ("PUT", "list-columns/ORDERS/custom/sample/source"), ("GET", "order-imports/history"),
        ("POST", "order-imports/preview"), ("POST", "order-imports/execute"),
        ("POST", "orders/9/customer-roles"), ("POST", "orders/9/counterparty-roles"),
        ("PATCH", "deposits/9/counterparty"), ("GET", "auth/release-acknowledgement"),
        ("POST", "auth/release-acknowledgement"), ("POST", "auth/change-username"),
        ("POST", "auth/change-password"),
    ]
    for method, path in denied:
        response = client.request(method, "/api/" + path, headers=auth, json={})
        assert response.status_code == 403, (path, response.text)
    configure("order.create", "order.import", "notification.read")
    assert client.get("/api/notifications/inbox", headers=auth).status_code == 200
    assert client.get("/api/notifications/profit-details", headers=auth).status_code == 403
    assert client.get("/api/order-imports/history", headers=auth).status_code == 200
    assert client.post("/api/order-imports/history/9/revert", headers=auth).status_code == 403
    for path in ("preview", "execute"):
        result = client.post("/api/order-imports/" + path, headers=auth, data={"edits": "[{}]", "existing": "skip"},
                             files={"file": ("book.xlsx", b"invalid")})
        assert result.status_code == 403
    configure("counterparty.create",
              "counterparty.update",
              "counterparty.merge",
              "lead.create",
              "lead.update",
              "lead.close",
              "lead.convert",
              "wechat.followup",
              "dictionary.update",
              "list-column.create",
              "list-column.source",
              "order.import",
              "order.import.edit",
              "order.import.revert",
              "user.update",
              "user.reset-password",
              "notification.read",
              "notification.profit",
              "ai-finder.use",
              "account.self",
              "release.read",
              "order.link.customer",
              "order.link.counterparty",
              "deposit.link")
    assert client.get("/api/notifications/inbox", headers=auth).status_code == 200
    deposit_data = {"pool_id": 1, "amount": "10", "paid_on": "2026-10-17", "operator_user_ids": [1]}
    created = client.post("/api/deposits", headers={**admin, "Idempotency-Key": "modal-deposit-001"}, json=deposit_data)
    assert created.status_code == 201, created.text
    path = f"/api/deposits/{created.json()['id']}"
    party = client.post("/api/counterparties", headers=admin, json={"display_name": "补关联同行", "type": "PEER", "source": "E2E"})
    link = {"counterparty_id": party.json()["id"]}
    configure("finance.read", "deposit.update", "counterparty.read")
    assert client.put(path, headers=auth, json={**deposit_data, **link}).status_code == 403
    configure("finance.read", "deposit.link", "counterparty.read")
    assert client.patch(path + "/counterparty", headers=auth, json=link).status_code == 200
    configure("customer.read", "lead.close")
    assert client.get("/api/users/options", headers=auth).status_code == 200
    assert client.get("/api/users", headers=auth).status_code == 403
    configure("customer.read")
    assert client.get("/api/notifications/inbox", headers=auth).status_code == 403


def test_delegated_user_edit_and_reset_protect_privileged_accounts(seeded_client: TestClient):
    client = seeded_client
    admin = {"X-Dev-User": "admin"}
    operator = _create_user(client, username="deskops", role="OPERATOR")
    assert client.patch(f"/api/users/{operator['id']}", headers=admin, json={"owner_scope": "ALL"}).status_code == 200
    normal = _create_user(client, username="trainee", role="VIEWER")
    privileged = _create_user(client, username="boss", role="ADMIN")
    original = _login(client, "trainee", "password123")
    auth = {"Authorization": "Bearer " + _login(client, "deskops", "password123")}
    changed = client.post("/api/auth/change-password", headers=auth,
                          json={"old_password": "password123", "new_password": "password456"})
    auth = {"Authorization": "Bearer " + changed.json()["access_token"]}

    def configure(role, permissions):
        result = client.put("/api/roles/" + role, headers=admin, json={"name": role + "岗位", "permissions": permissions})
        assert result.status_code == 200, result.text

    path = f"/api/users/{normal['id']}"
    reset = {"password": "new-password-123"}
    configure("OPERATOR", ["user.update"])
    assert client.patch(path, headers=auth, json={"display_name": "更新姓名"}).status_code == 200
    for fields in ({"role": "ADMIN"}, {"pool_ids": [1]}, {"is_active": False}, {"phone": "13912345678"}):
        assert client.patch(path, headers=auth, json=fields).status_code == 403
    assert client.post(path + "/reset-password", headers=auth, json=reset).status_code == 403
    configure("OPERATOR", ["user.reset-password"])
    assert client.patch(path, headers=auth, json={"display_name": "拒绝"}).status_code == 403
    for target in (privileged, operator, normal):
        assert client.post(f"/api/users/{target['id']}/reset-password", headers=auth, json=reset).status_code == 403
    assert client.post("/api/teams", headers=admin, json={"name": "历史团队"}).status_code == 201
    team = client.post("/api/teams", headers=admin, json={"name": "限权团队", "enabled_modules": ["organization"]})
    assert team.status_code == 201, team.text
    for member in (operator, normal):
        assigned = client.patch(f"/api/users/{member['id']}", headers=admin, json={"team_ids": [team.json()["id"]]})
        assert assigned.status_code == 200, assigned.text
    configure("VIEWER", ["customer.read"])
    assert client.post(path + "/reset-password", headers=auth, json=reset).status_code == 403
    configure("VIEWER", [])
    visible = client.get("/api/users", headers=auth)
    assert visible.status_code == 200
    assert [row["id"] for row in visible.json() if row["username"] in {"trainee", "boss", "deskops"}] == [normal["id"]]
    assert client.post(path + "/reset-password", headers=auth, json=reset).status_code == 200
    assert client.get("/api/auth/me", headers={"Authorization": "Bearer " + original}).status_code == 401
    assert _login(client, "trainee", reset["password"])
    assert client.get("/api/roles", headers=auth).status_code == 403


def test_handover_rechecks_recipient_before_moving_orders(seeded_db):
    import pytest
    from sqlalchemy import update
    from app.core.errors import Validation
    from app.domain.users import User
    from app.settings.users.members.writes import update_user

    cached = seeded_db.get(User, 3)
    assert cached.is_active
    seeded_db.execute(update(User).where(User.id == 3).values(is_active=False).execution_options(synchronize_session=False))
    with pytest.raises(Validation, match="交接目标必须是启用用户"):
        update_user(seeded_db, 2, changes={"is_active": False, "handover_user_id": 3}, actor="pytest")
    assert seeded_db.get(User, 2).is_active


def test_independent_role_grants_preserve_legacy_and_honor_explicit_revocation(client: TestClient, db):
    from app.domain.users import CustomRole

    admin = {"X-Dev-User": "admin"}
    auth = {"X-Dev-User": "viewer"}
    legacy = ["order.create", "report.export", "wechat.read", "policy.manage"]
    db.add(CustomRole(code="VIEWER", name="旧查看岗", permissions=legacy))
    db.commit()
    effective = set(client.get("/api/auth/me", headers=auth).json()["permissions"])
    assert {"order.read", "inventory.read", "order.export", "inventory.export", "installment.read",
            "wechat.read", "policy.start-date", "policy.read"} <= effective
    assert not {"wechat.read.all", "wechat.read.team", "wechat.export"} & effective
    assert db.get(CustomRole, "VIEWER").permissions == legacy
    for grants in (legacy, ["order.read"], ["inventory.read"], ["installment.read"], ["finance.read"],
                   ["finance.overview.read"], ["cashflow.read"], ["deposit.read"], ["studio.read"],
                   ["policy.read"], ["deposit.post"], ["studio.create"], ["payroll.read"],
                   ["artwork.configure"], ["artwork.usage.read"], ["option-set.manage"], ["option-set.ai"], []):
        result = client.put("/api/roles/VIEWER", headers=admin, json={"name": "旧查看岗", "permissions": grants})
        assert result.status_code == 200, result.text
        assert set(result.json()["permissions"]) == set(grants)
        assert set(client.get("/api/auth/me", headers=auth).json()["permissions"]) == set(grants)
        for code, path in {
            "order.read": "/orders", "inventory.read": "/stocks/inventory/ledger",
            "installment.read": "/installments", "finance.overview.read": "/pools/balances",
            "cashflow.read": "/cashflows?ledger_type=BUSINESS", "deposit.read": "/deposits/page",
            "studio.read": "/cashflows/studio-summary", "policy.read": "/profit-allocation/rules",
            "artwork.configure": "/artwork-settings/configuration", "artwork.usage.read": "/artwork-settings/usage",
            "option-set.ai": "/ai-configuration",
        }.items():
            response = client.get("/api" + path, headers=auth)
            assert response.status_code == (200 if code in grants else 403), (grants, path, response.text[:120])
        if "deposit.post" in grants or "studio.create" in grants:
            assert client.get("/api/users/options", headers=auth).status_code == 200
            assert client.get("/api/users", headers=auth).status_code == 403


@pytest.mark.parametrize(("action", "expected_status"), [
    ("create", 200), ("calibrate", 200), ("resolve", 200), ("correct", 403), (None, 403),
])
def test_reconciliation_operator_choices_require_an_action_with_operators(seeded_client: TestClient, action, expected_status):
    client = seeded_client
    permissions = ["reconciliation.read"]
    if action:
        permissions.append(f"reconciliation.{action}")
    result = client.put("/api/roles/VIEWER", headers={"X-Dev-User": "admin"},
                        json={"name": "对账专岗", "permissions": permissions})
    assert result.status_code == 200, result.text
    auth = {"X-Dev-User": "viewer"}
    choices = client.get("/api/users/options", headers=auth)
    assert choices.status_code == expected_status, choices.text
    if expected_status == 200:
        assert choices.json() and all(person["is_active"] for person in choices.json())
    assert client.get("/api/users", headers=auth).status_code == 403


@pytest.mark.parametrize("permission", ["order.export", "inventory.export", "wechat.read.team", "wechat.read.all", "order.password.read", "customer.contact.read", "customer.contact.export"])
def test_role_rejects_new_scope_or_export_without_read(client: TestClient, permission):
    result = client.post("/api/roles", headers={"X-Dev-User": "admin"},
                         json={"name": "缺少读取权限", "permissions": [permission]})
    assert result.status_code in (400, 422), result.text
    assert permission not in result.json()["message"]
    assert "." not in result.json()["message"]
    assert "需要" in result.text


def test_organization_delegation_cannot_grant_self_or_manage_assigned_roles(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    delegated = {"X-Dev-User": "viewer"}

    def configure(*codes):
        result = client.put("/api/roles/VIEWER", headers=admin, json={"name": "委派岗", "permissions": list(codes)})
        assert result.status_code == 200, result.text

    configure("role.manage", "role.create", "role.status", "role.delete", "release.read")
    path = "/api/roles"
    grant = {"name": "发布记录", "permissions": ["release.read"]}
    assert client.post(path, headers=delegated, json={**grant, "permissions": ["order.read"]}).status_code == 403
    assert client.put(path + "/VIEWER", headers=delegated, json=grant).status_code == 403
    role = client.post(path, headers=delegated, json=grant)
    assert role.status_code == 201, role.text
    code = role.json()["code"]
    account = dict(username="delegated-limited", display_name="委派创建", password="password123", role=code)
    assert client.post("/api/users", headers=delegated, json=account).status_code == 403
    configure("user.manage", "release.read")
    assert client.post(path, headers=delegated, json=grant).status_code == 403
    assert client.post("/api/teams", headers=delegated, json={"name": "不可建团队"}).status_code == 403
    for change in (dict(role="ADMIN"), dict(role="VIEWER"), dict(owner_scope="ALL"), dict(pool_ids=[1]), dict(team_ids=[1])):
        assert client.post("/api/users", headers=delegated, json={**account, **change}).status_code == 403
    user = client.post("/api/users", headers=delegated, json=account)
    assert user.status_code == 201, user.text
    configure("role.manage", "role.create", "role.status", "role.delete", "release.read")
    assert client.put(path + "/" + code, headers=delegated, json=grant).status_code == 403
    assert client.patch(path + "/" + code + "/status", headers=delegated, json={"is_active": False}).status_code == 403
    assert client.delete(path + "/" + code, headers=delegated).status_code == 403
    configure("team.create")
    team = client.post("/api/teams", headers=delegated, json={"name": "仅新增"})
    assert team.status_code == 201, team.text
    team_path = "/api/teams/" + str(team.json()["id"])
    assert client.patch(team_path, headers=delegated, json={"is_active": False}).status_code == 403
    configure("team.status")
    assert client.patch(team_path, headers=delegated, json={"is_active": False}).status_code == 200
    assert client.patch(team_path, headers=delegated, json={"name": "禁止改名"}).status_code == 403


def test_stale_user_and_role_permissions_are_rejected(client, headers):
    user = _create_user(client)
    url = f"/api/users/{user['id']}"
    change = {"display_name": "首次修改", "expected_revision": user["revision"]}
    first = client.patch(url, headers=headers, json=change)
    assert first.status_code == 200, first.text
    stale = client.patch(url, headers=headers, json={**change, "display_name": "另一位管理员"})
    assert stale.status_code == 409, stale.text
    role = client.post("/api/roles", headers=headers, json={"name": "查看资料", "permissions": []}).json()
    url = "/api/roles/" + role["code"]
    grant = {"name": role["name"], "permissions": ["customer.read"], "expected_revision": role["revision"]}
    assert client.put(url, headers=headers, json=grant).status_code == 200
    assert client.put(url, headers=headers, json={**grant, "permissions": []}).status_code == 409
    assert client.delete(url, headers={**headers, "If-Match": role["revision"]}).status_code == 409


def test_all_permissions_round_trip_without_implicit_grants(client: TestClient):
    from app.core.security import ALL_PERMISSIONS
    admin = {"X-Dev-User": "admin"}
    viewer = {"X-Dev-User": "viewer"}
    roles = client.get("/api/roles", headers=admin).json()
    assert {role["code"] for role in roles if "weibo.use" in role["permissions"]} == {"ADMIN", "CUSTOM_SUPER_ADMIN"}
    assert {role["code"] for role in roles if "order.password.read" in role["permissions"]} == {"ADMIN", "CUSTOM_SUPER_ADMIN"}
    assert {role["code"] for role in roles if "customer.contact.export" in role["permissions"]} == {"ADMIN", "CUSTOM_SUPER_ADMIN"}
    assert {role["code"] for role in roles if "customer.contact.read" in role["permissions"]} == {"ADMIN", "CUSTOM_SUPER_ADMIN", "OPERATOR"}
    dependencies = {"customer.contact.read": "customer.read", "order.password.read": "order.read", "order.export": "order.read", "inventory.export": "inventory.read",
                    "wechat.read.team": "wechat.read", "wechat.read.all": "wechat.read"}
    for code in sorted(ALL_PERMISSIONS):
        grants = [code, dependencies[code]] if code in dependencies else [code]
        if code == "customer.contact.export":
            grants.extend(["customer.read", "customer.contact.read", "customer.export"])
        saved = client.put("/api/roles/VIEWER", headers=admin, json={"name": "逐项验证", "permissions": grants})
        assert saved.status_code == 200, (code, saved.text)
        assert saved.json()["permissions"] == sorted(grants)
        assert set(client.get("/api/auth/me", headers=viewer).json()["permissions"]) == set(grants)
    invalid = client.put("/api/roles/VIEWER", headers=admin, json={"name": "拒绝内部标记", "permissions": ["@independent-v1"]})
    assert invalid.status_code == 422


def test_ordinary_admin_cannot_elevate_or_reset_super_admin(client: TestClient):
    root = _create_user(client, username="root-test", role="CUSTOM_SUPER_ADMIN")
    ordinary = _create_user(client, username="ordinary-admin", role="ADMIN")
    token = _login(client, "ordinary-admin", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"},
                          json={"old_password": "password123", "new_password": "password456"})
    auth = {"Authorization": f"Bearer {changed.json()['access_token']}"}
    me = client.get("/api/auth/me", headers=auth).json()
    assert me["role"] == "ADMIN" and not {"studio.withdraw", "studio.invest"}.intersection(me["permissions"])
    assert client.get(f"/api/users/{root['id']}/access-preview", headers=auth).status_code == 403
    assert client.get(f"/api/users/{ordinary['id']}/access-preview", headers=auth).status_code == 200
    assert client.patch(f"/api/users/{ordinary['id']}", headers=auth, json={"role": "CUSTOM_SUPER_ADMIN"}).status_code == 403
    assert client.post(f"/api/users/{root['id']}/reset-password", headers=auth, json={"password": "password789"}).status_code == 403
    for permission in ("studio.invest", "studio.withdraw"):
        assert client.post("/api/roles", headers=auth, json={"name": "越权", "permissions": [permission]}).status_code == 403


def test_installment_action_grants_do_not_reauthorize_sibling_operations(client: TestClient):
    from app.core.security import effective_grants, stored_grants

    assert "installment.waive" in effective_grants(["@independent-v1", "order.update"])
    assert "installment.pay" in effective_grants(["finance.order.event.post"])
    explicit = stored_grants(["order.update", "order.event.post", "installment.extend"])
    assert effective_grants(explicit) == {"order.update", "order.event.post", "installment.extend"}

    admin = {"X-Dev-User": "admin"}
    actor = {"X-Dev-User": "viewer", "Idempotency-Key": "installment-isolated-grant"}
    actions = {
        "installment.recover": ("recover", {"occurred_on": "2026-12-22", "note": "回收", "recovery_cost": "0"}),
        "installment.default": ("default", {"reason": "测试违约处置"}),
        "installment.waive": ("schedules/1/waive", {"amount": "1", "waived_on": "2026-12-22"}),
        "installment.extend": ("schedules/1/extend", {"new_due_on": "2027-01-22"}),
        "installment.pay": ("payments", {"paid_on": "2026-12-22", "amount": "1", "pool_id": 1}),
        "installment.settle": ("settle-early", {"paid_on": "2026-12-22", "pool_id": 1}),
    }
    for grant in actions:
        response = client.put("/api/roles/VIEWER", headers=admin, json={
            "name": "分期操作", "permissions": ["installment.read", grant],
        })
        assert response.status_code == 200
        for code, (path, body) in actions.items():
            result = client.post(f"/api/installments/2000000000/{path}", headers=actor, json=body)
            assert result.status_code == (404 if code == grant else 403), (grant, code, result.text)


def test_deactivation_requires_integer_employee_id(seeded_client, seeded_db, headers):
    """单工作室交接不能把布尔值当作编号 1 的接手人，拒绝时保留账号与订单。"""
    from app.business.orders.creation.create import create_order

    order = create_order(seeded_db, order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [2]}, actor="pytest")
    seeded_db.commit()
    for invalid in (True, 1.0, "1", 2147483648):
        response = seeded_client.patch("/api/users/2", headers=headers,
                                       json={"is_active": False, "handover_user_id": invalid})
        assert response.status_code == 422, response.text
        seeded_db.refresh(order)
        assert order.business_operator_ids[0] == 2 and seeded_db.get(User, 2).is_active
    saved = seeded_client.patch("/api/users/2", headers=headers, json={"is_active": False, "handover_user_id": 1})
    assert saved.status_code == 200, saved.text
    seeded_db.refresh(order)
    assert order.business_operator_ids[0] == 1 and not seeded_db.get(User, 2).is_active
