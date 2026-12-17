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
from app.settings.users import users as service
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
    base = ["order.create", "order.update", "order.event.post"]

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


def test_default_role_name_matches_role_management_after_login(client: TestClient):
    roles = client.get('/api/roles', headers={'X-Dev-User': 'admin'}).json()
    viewer_name = next(role['name'] for role in roles if role['code'] == 'VIEWER')
    _create_user(client, username='default-viewer')
    login = client.post('/api/auth/login', json={'username': 'default-viewer', 'password': 'password123'})
    assert login.status_code == 200, login.text
    assert login.json()['user']['role_name'] == viewer_name
    me = client.get('/api/auth/me', headers={'Authorization': f"Bearer {login.json()['access_token']}"})
    assert me.status_code == 200, me.text
    assert me.json()['role_name'] == viewer_name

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
        "name": "订单导出", "permissions": ["report.export", "order.create"],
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
    assert client.get("/api/reports/order-profit/export.csv", headers=auth).status_code == 200

def test_custom_role_can_control_installment_and_cashflow_exports_independently(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    role = client.post("/api/roles", headers=admin, json={"name": "查看资金", "permissions": ["finance.read"]})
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
    updated = client.put(f"/api/roles/{role.json()['code']}", headers=admin, json={"name": "可导出资金", "permissions": ["finance.read", "installment.export", "cashflow.export"]})
    assert updated.status_code == 200, updated.text
    for path in ("/api/installments/export.csv", "/api/installments/export.xlsx", "/api/cashflows/export.csv"):
        assert client.get(path, headers=auth).status_code == 200, path

def test_builtin_roles_keep_existing_export_capabilities(client: TestClient):
    response = client.get("/api/roles", headers={"X-Dev-User": "admin"})
    assert response.status_code == 200
    roles = {item["code"]: set(item["permissions"]) for item in response.json() if item["system"]}
    assert set(roles) == {"ADMIN", "OPERATOR", "FINANCE", "AUDITOR", "VIEWER", "EMPLOYEE"}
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
    assert client.delete("/api/roles/OPERATOR", headers=admin).status_code == 422

def test_reenabled_system_role_returns_display_name(client: TestClient):
    admin = {"X-Dev-User": "admin"}
    _create_user(client, username="reenabled-operator", role="OPERATOR")
    assert client.patch("/api/roles/OPERATOR/status", headers=admin, json={"is_active": False}).status_code == 200
    assert client.patch("/api/roles/OPERATOR/status", headers=admin, json={"is_active": True}).status_code == 200
    login = client.post("/api/auth/login", json={"username": "reenabled-operator", "password": "password123"})
    assert login.status_code == 200, login.text
    assert login.json()["user"]["role_name"] == "业务经办人"
    me = client.get("/api/auth/me", headers={"Authorization": f"Bearer {login.json()['access_token']}"})
    assert me.status_code == 200, me.text
    assert me.json()["role_name"] == "业务经办人"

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

def test_create_user_with_unknown_team_ids(client: TestClient):
    response = client.post(
        "/api/users",
        json={
            "username": "carol",
            "display_name": "Carol",
            "password": "password123",
            "team_ids": [999],
        },
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["details"]["team_ids"] == [999]

def test_create_user_with_unknown_pool_ids(client: TestClient):
    response = client.post(
        "/api/users",
        json={
            "username": "pool-user",
            "display_name": "池授权用户",
            "password": "password123",
            "pool_ids": [999],
        },
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["details"]["pool_ids"] == [999]

def test_create_user_with_existing_team_ids(client: TestClient):
    team = client.post(
        "/api/teams",
        json={"name": "一组"},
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

def test_update_user_invalid_role(client: TestClient):
    created = _create_user(client)
    response = client.patch(
        f"/api/users/{created['id']}",
        json={"role": "KING"},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "无效角色"

def test_update_user_invalid_owner_scope_rejected(client: TestClient):
    created = _create_user(client)
    response = client.patch(
        f"/api/users/{created['id']}",
        json={"owner_scope": "PUBLIC"},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "无效数据范围"

def test_update_user_explicit_blank_display_name_rejected(client: TestClient):
    created = _create_user(client)
    response = client.patch(
        f"/api/users/{created['id']}",
        json={"display_name": "   "},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "显示名称不能为空"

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
        owner_id=1, actor="pytest",
    )

    with pytest.raises(Validation, match="转交或明确保留") as exc:
        service.update_user(
            seeded_db, 1, changes={"is_active": False}, actor="pytest"
        )

    assert exc.value.details["active_order_count"] == 1
    seeded_db.refresh(seeded_db.get(User, 1))
    assert seeded_db.get(User, 1).is_active is True
    assert seeded_db.get(Order, order.id).owner_id == 1

def test_user_deactivation_handover_moves_active_orders_and_records_audit(seeded_db):
    from app.business.orders.creation.create import create_order

    order = create_order(
        seeded_db, order_type="HS", trade_date=date.today(), owner_id=1, actor="pytest",
    )
    updated = service.update_user(
        seeded_db,
        1,
        changes={"is_active": False, "handover_user_id": 2},
        actor="admin",
    )

    assert updated.is_active is False
    assert updated.handover_user_id == 2
    assert updated.deactivated_on == date.today()
    assert seeded_db.get(Order, order.id).owner_id == 2
    actions = {
        row.action for row in seeded_db.scalars(select(AuditLog)).all()
    }
    assert AuditAction.USER_DEACTIVATE.value in actions
    assert AuditAction.USER_HANDOVER.value in actions

def test_user_deactivation_rejects_inactive_handover_target(seeded_db):
    from app.business.orders.creation.create import create_order

    target = seeded_db.get(User, 2)
    target.is_active = False
    seeded_db.flush()
    create_order(
        seeded_db, order_type="HS", trade_date=date.today(), owner_id=1, actor="pytest",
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
