"""AUTH-01 auth 路由契约测试：登录 / 改密 / 登出 / 用户管理 / 团队管理。

覆盖策略：
- 登录链路用「POST /users 建号 → POST /auth/login 换 token → Bearer 调后续端点」全链路；
- 权限分支用 `X-Dev-User` 切换 dev 身份（admin 恒过、viewer 必 403）；
- 数据隔离沿用 tests/backend/conftest.py 的「跑完清库」策略，不跨用例泄漏。
"""
from __future__ import annotations

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.settings.users.teams import writes as service
from app.core.errors import Validation
from app.core.tokens import hash_password
from app.core.security import CurrentUser
from app.core.settings import Settings
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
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

def test_reset_password_not_found(client: TestClient):
    response = client.post(
        "/api/users/999/reset-password",
        json={"password": "resetpass1"},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "用户不存在"


def test_team_creation_rename_and_deactivation(client: TestClient):
    response = client.get("/api/teams", headers={"X-Dev-User": "viewer"})
    assert response.status_code == 200
    assert response.json() == []

    admin = {"X-Dev-User": "admin"}
    manual = client.post("/api/teams", json={"code": "team_99", "name": "一组"}, headers=admin)
    assert manual.status_code == 422
    blank = client.post("/api/teams", json={"name": "   "}, headers=admin)
    assert blank.status_code == 422
    assert blank.json()["message"] == "团队名称不能为空"

    response = client.post(
        "/api/teams",
        json={"name": " 一组 ", "description": " desc "},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["code"] == "team_01"
    assert body["team_type"] == "SELF"
    url = f"/api/teams/{body['id']}"
    profile = {"team_type": "TRIAL", "contact_name": "李经理", "contact_phone": "13800000000",
               "expires_on": "2030-12-31", "member_limit": 2}
    saved = client.patch(url, headers=admin, json={**profile, "expected_revision": body["revision"]})
    assert saved.status_code == 200, saved.text
    assert profile.items() <= saved.json().items()
    assert client.get("/api/teams", headers={"X-Dev-User": "viewer"}).json()[0]["contact_phone"] is None
    assert client.patch(url, headers=admin, json={"member_limit": 0}).status_code == 422
    assert client.patch(url, headers=admin, json={"expires_on": None}).json()["expires_on"] is None
    assert body["name"] == "一组"
    assert body["is_active"] is True

    response = client.patch(
        f"/api/teams/{body['id']}",
        json={"name": "   "},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "团队名称不能为空"

    response = client.patch(
        f"/api/teams/{body['id']}",
        json={"name": "一组改名", "is_active": False},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["name"] == "一组改名"
    assert body["is_active"] is False

def test_create_team_non_admin_forbidden(client: TestClient):
    response = client.post(
        "/api/teams",
        json={"name": "九组"},
        headers={"X-Dev-User": "viewer"},
    )
    assert response.status_code == 403

def test_update_team_not_found(client: TestClient):
    response = client.patch(
        "/api/teams/999",
        json={"name": "无人"},
        headers={"X-Dev-User": "admin"},
    )
    assert response.status_code == 422
    assert response.json()["message"] == "团队不存在"

def test_team_service_rejects_invalid_changes(seeded_db):
    team = service.create_team(
        seeded_db, name="服务团队", description=None, actor="pytest"
    )
    with pytest.raises(Validation):
        service.update_team(
            seeded_db, team.id, changes={"unknown_field": "ignored"}, actor="pytest"
        )
    with pytest.raises(Validation, match="启用状态必须为布尔值"):
        service.update_team(
            seeded_db, team.id, changes={"is_active": "false"}, actor="pytest"
        )

    seeded_db.commit()
    seeded_db.refresh(team)
    assert team.is_active is True

def test_admin_mutations_write_audit(client: TestClient, db: Session):
    created = _create_user(client)
    updated = client.patch(
        f"/api/users/{created['id']}",
        json={"display_name": "Alice Wang"},
        headers={"X-Dev-User": "admin"},
    )
    assert updated.status_code == 200, updated.text
    reset = client.post(
        f"/api/users/{created['id']}/reset-password",
        json={"password": "resetpass1"},
        headers={"X-Dev-User": "admin"},
    )
    assert reset.status_code == 200, reset.text
    team = client.post(
        "/api/teams",
        json={"name": "一组"},
        headers={"X-Dev-User": "admin"},
    )
    assert team.status_code == 201, team.text
    team_update = client.patch(
        f"/api/teams/{team.json()['id']}",
        json={"name": "一组改名"},
        headers={"X-Dev-User": "admin"},
    )
    assert team_update.status_code == 200, team_update.text

    from app.shared.team_scope import reset_scope
    reset_scope(db)  # 平台侧核对建队前后的全部审计
    actions = {
        row.action
        for row in db.scalars(select(AuditLog).order_by(AuditLog.id)).all()
    }
    assert {
        AuditAction.USER_CREATE.value,
        AuditAction.USER_UPDATE.value,
        AuditAction.PASSWORD_RESET.value,
        AuditAction.TEAM_CREATE.value,
        AuditAction.TEAM_UPDATE.value,
    } <= actions


def test_login_user_created_directly_in_db(client: TestClient, db: Session):
    # 直接落库的用户同样可登录（覆盖 login 对 DB 行的读取路径）
    db.add(
        User(
            username="frank",
            display_name="Frank",
            password_hash=hash_password("password123"),
        )
    )
    db.flush()
    response = client.post(
        "/api/auth/login", json={"username": " frank ", "password": "password123"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["user"]["username"] == "frank"

def test_bearer_permissions_refresh_after_user_role_change(
    seeded_client: TestClient,
):
    created = _create_user(seeded_client, username="live-role", role="VIEWER")
    token = _login(seeded_client, "live-role", "password123")
    changed = seeded_client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"}, json={"old_password": "password123", "new_password": "newpassword1"})
    assert changed.status_code == 200, changed.text
    token = changed.json()["access_token"]

    updated = seeded_client.patch(
        f"/api/users/{created['id']}",
        json={"role": "OPERATOR"},
        headers={"X-Dev-User": "admin"},
    )
    assert updated.status_code == 200, updated.text

    response = seeded_client.post(
        "/api/customers",
        json={"display_name": "权限即时生效"},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 201, response.text

    admin = {"X-Dev-User": "admin"}
    auth = {"Authorization": f"Bearer {token}"}
    # 首个工作室先承接历史数据，功能限制在独立工作室验证。
    assert seeded_client.post("/api/teams", headers=admin, json={"name": "宜游轩"}).status_code == 201
    team = seeded_client.post("/api/teams", headers=admin, json={"name": "仅基础权限", "enabled_modules": []})
    assigned = seeded_client.patch(f"/api/users/{created['id']}", headers=admin, json={"team_ids": [team.json()["id"]]})
    assert assigned.status_code == 200, assigned.text
    assert set(seeded_client.get("/api/auth/me", headers=auth).json()["permissions"]) == {"account.self", "release.read"}
    assert seeded_client.post("/api/customers", headers=auth, json={"display_name": "禁止新增"}).status_code == 403


def test_bearer_permissions_refresh_after_user_deactivation(client: TestClient):
    created = _create_user(client, username="live-active", role="OPERATOR")
    token = _login(client, "live-active", "password123")

    updated = client.patch(
        f"/api/users/{created['id']}",
        json={"is_active": False},
        headers={"X-Dev-User": "admin"},
    )
    assert updated.status_code == 200, updated.text

    response = client.get(
        "/api/auth/me",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 401

def test_current_user_owner_scope_model():
    """CurrentUser 的数据范围模型是权限隔离的底座，单独钉住。

    - 管理员可见任意账户，非管理员 ALL 范围仍按账户授权；
    - TEAM 范围按 pool_ids 判定可见性；
    - SELF 范围（pool_ids 为空）看不到任何具体池。
    """
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    assert admin.is_admin is True
    assert admin.can_see_pool(999) is True
    full = CurrentUser.build(id=9, username="all", roles=["FINANCE"], owner_scope="ALL", pool_ids=frozenset({1}))
    assert full.can_see_pool(1) and not full.can_see_pool(2)

    scoped = CurrentUser.build(
        id=2, username="op", roles=["OPERATOR"], owner_scope="TEAM",
        pool_ids=frozenset({1, 2}), team_ids=frozenset({1}),
    )
    assert scoped.is_admin is False
    assert scoped.can_see_pool(1) is True
    assert scoped.can_see_pool(2) is True
    assert scoped.can_see_pool(3) is False

    self_only = CurrentUser.build(
        id=3, username="self", roles=["VIEWER"], owner_scope="SELF",
    )
    # SELF 无任何池授权（pool_ids 为空）→ 看不到任何具体池
    assert self_only.can_see_pool(1) is False

def test_is_production_normalizes_case_and_space():
    """仅规范化后的 production 启用生产模式。"""
    for raw, expected in (("development", False), ("staging", False), ("PRODUCTION", True), (" production ", True)):
        settings = Settings(app_env=raw, jwt_secret_key="test-secret-key-for-auth-teams-32chars")
        assert settings.is_production is expected, raw

def test_disabling_team_revokes_peer_scope_without_erasing_membership(seeded_db):
    from app.shared.scope import owner_scope_ids, visible_pool_ids

    team = service.create_team(seeded_db, name="临时协作", description=None, actor="admin")
    peer = User(username="peer-scope", display_name="协作人", password_hash="unused", team_ids=[team.id])
    seeded_db.add(peer)
    seeded_db.flush()
    user = CurrentUser.build(id=9001, username="leader", roles=["OPERATOR"], owner_scope="TEAM",
                             team_ids=frozenset({team.id}), pool_ids=frozenset({7}))
    assert peer.id in owner_scope_ids(seeded_db, user)
    team.is_active = False
    seeded_db.flush()
    assert owner_scope_ids(seeded_db, user) == {user.id}
    assert visible_pool_ids(user) == [7]
    assert peer.team_ids == [team.id]
    team.is_active = True
    seeded_db.flush()
    assert peer.id in owner_scope_ids(seeded_db, user)


def test_stale_team_status_rejected(client, headers):
    created = client.post("/api/teams", headers=headers, json={"name": "测试组"}).json()
    url = f"/api/teams/{created['id']}"
    data = {"is_active": False, "expected_revision": created["revision"]}
    assert client.patch(url, headers=headers, json=data).status_code == 200
    assert client.patch(url, headers=headers, json={**data, "is_active": True}).status_code == 409


def test_team_modules_restrict_role_and_live_requests(client: TestClient):
    """团队只能收窄角色，旧令牌、跨团队和直接调用接口均受限。"""
    from app.core.security import ALL_PERMISSIONS

    admin = {"X-Dev-User": "admin"}
    catalog = client.get("/api/teams/modules", headers=admin).json()
    codes = [code for group in catalog for code in group["permissions"]]
    assert len(codes) == len(set(codes))
    assert set(codes) == ALL_PERMISSIONS - {"account.self", "release.read"}
    assert "investment.read" in next(group["permissions"] for group in catalog if group["key"] == "reports")
    assert client.get("/api/teams/modules", headers={"X-Dev-User": "viewer"}).status_code == 403
    # 首个工作室先承接历史数据，功能限制在独立工作室验证。
    assert client.post("/api/teams", headers=admin, json={"name": "宜游轩"}).status_code == 201
    first = client.post("/api/teams", headers=admin, json={"name": "试用", "enabled_modules": ["customers"]}).json()
    second = client.post("/api/teams", headers=admin, json={"name": "演示"}).json()
    role = client.post("/api/roles", headers=admin, json={
        "name": "团队只读", "permissions": ["customer.read", "report.read", "account.self"],
    }).json()
    created = client.post("/api/users", headers=admin, json={
        "username": "limited-team", "display_name": "受限成员", "role": role["code"],
        "team_ids": [first["id"], second["id"]], "password": "password123",
    })
    assert created.status_code == 201, created.text
    token = _login(client, "limited-team", "password123")
    auth = {"Authorization": f"Bearer {token}"}
    changed = client.post("/api/auth/change-password", headers=auth, json={
        "old_password": "password123", "new_password": "password456",
    })
    auth = {"Authorization": "Bearer " + changed.json()["access_token"]}
    assert client.get("/api/customers", headers=auth).status_code == 200
    assert client.get("/api/auth/me", headers=auth).json()["team_choices"] == [
        {"id": first["id"], "name": "试用"}]
    assert client.get("/api/customers", headers={**auth, "X-Team-Id": str(second["id"])}).status_code == 403
    auth["X-Team-Id"] = str(first["id"])
    preview = f"/api/users/{created.json()['id']}/access-preview"
    assert client.get(preview, headers=auth).status_code == 403
    result = client.get(preview, headers=admin)
    assert result.status_code == 200, result.text
    assert result.json()["permissions"] == client.get("/api/auth/me", headers=auth).json()["permissions"]
    assert result.json()["role_permissions"] == ["account.self", "customer.read", "report.read"]
    assert result.json()["team_id"] == first["id"]
    assert set(result.json()) == {"revision", "role_permissions", "permissions", "team_id", "same_team"}
    assert client.get("/api/auth/me", headers=auth).json()["permissions"] == ["account.self", "customer.read"]
    assert client.get("/api/customers", headers=auth).status_code == 200
    assert client.post("/api/customers", headers=auth, json={"display_name": "越权"}).status_code == 403
    url = f"/api/teams/{second['id']}"
    patch = {"expected_revision": second["revision"], "enabled_modules": ["reports"]}
    assert client.patch(url, headers=auth, json=patch).status_code == 403
    assert client.patch(url, headers=admin, json={**patch, "enabled_modules": ["unknown"]}).status_code == 422
    saved = client.patch(url, headers=admin, json=patch)
    assert saved.status_code == 200, saved.text
    assert client.patch(url, headers=admin, json=patch).status_code == 409
    assert client.get(preview, headers=admin).json()["permissions"] == ["account.self"]
    assert client.get("/api/auth/me", headers=auth).json()["permissions"] == ["account.self"]
    assert client.get("/api/customers", headers=auth).status_code == 403
    restored = client.patch(url, headers=admin, json={
        "expected_revision": saved.json()["revision"], "enabled_modules": None,
    })
    assert restored.status_code == 200
    assert client.get("/api/customers", headers=auth).status_code == 200


def test_team_history_backfill_preserves_user_and_business_values(db: Session):
    from app.domain.foundation import DocumentSequence
    from app.domain.users import Team
    from scripts.maintenance.backfill_team_ownership import assign_history

    team = Team(name="宜游轩", code="team_01")
    member = User(username="existing", display_name="原员工", password_hash="unused", pool_ids=[7])
    sequence = DocumentSequence(sequence_key="legacy", prefix="HS", current_value=178)
    db.add_all([team, member, sequence])
    db.flush()
    original_time = sequence.updated_at
    assert assign_history(db, apply=False) == (1, {"document_sequences": 1})
    assert member.team_ids == [] and sequence.team_id is None
    assert assign_history(db, apply=True) == (1, {"document_sequences": 1})
    sequence = db.get(DocumentSequence, sequence.id, populate_existing=True)
    assert sequence.team_id == team.id and sequence.current_value == 178 and sequence.updated_at == original_time
    assert member.team_ids == [team.id] and member.pool_ids == [7] and member.owner_scope == "SELF"
    assert assign_history(db, apply=True) == (0, {})
    assert len(db.scalars(select(AuditLog).where(AuditLog.actor == "team_ownership_backfill")).all()) == 2
    db.add(Team(name="其他工作室", code="other_workspace"))
    db.flush()
    with pytest.raises(RuntimeError, match="不唯一"):
        assign_history(db, apply=True)


def test_team_isolation_live_customer_and_export(client: TestClient, db: Session):
    """两个团队独立发号，列表、按 ID 读取、修改和导出均不得串组。"""
    from app.domain.parties import Customer
    from app.shared.team_scope import reset_scope

    admin = {"X-Dev-User": "admin"}
    customers = []
    for i in (1, 2):
        team = client.post("/api/teams", headers=admin, json={"name": f"工作室{i}"})
        assert team.status_code == 201, team.text
        key = team.json()["id"]
        name = f"desk{i}"
        created = client.post("/api/users", headers=admin, json={
            "username": name, "password": "password123", "display_name": name, "role": "OPERATOR",
            "owner_scope": "ALL", "team_ids": [key],
        })
        assert created.status_code == 201, created.text
        token = _login(client, name, "password123")
        changed = client.post("/api/auth/change-password", headers={"Authorization": "Bearer " + token},
                              json={"old_password": "password123", "new_password": "password456"})
        auth = {"Authorization": "Bearer " + changed.json()["access_token"]}
        result = client.post("/api/customers", headers=auth, json={"display_name": f"专属客户{i}"})
        assert result.status_code == 201, result.text
        customers.append((key, auth, result.json()["customer"]["id"]))
    reset_scope(db)
    assert [(c.team_id, c.customer_no) for c in db.scalars(select(Customer).order_by(Customer.id))] == [
        (key, "CUS0001") for key, _, _ in customers]
    first, second = customers
    auth = first[1]
    for path in ("/api/customers", "/api/customers/export.csv"):
        response = client.get(path, headers=auth)
        assert response.status_code == 200, response.text
        assert "专属客户1" in response.text and "专属客户2" not in response.text
    wrong = f"/api/customers/{second[2]}"
    assert client.get(wrong, headers=auth).status_code in (403, 404)
    revision = client.get(wrong, headers=second[1]).json()["revision"]
    assert client.patch(wrong, headers=auth, json={
        "display_name": "越界", "expected_revision": revision,
    }).status_code in (403, 404)
    assert client.get(wrong, headers={**auth, "X-Team-Id": str(second[0])}).status_code == 403
    assert client.get(wrong, headers=second[1]).json()["display_name"] == "专属客户2"


def test_team_isolation_orm_cache_aggregate_and_writes(db: Session):
    """切换团队后，缓存、聚合、批量写入和关联字段均受限。"""
    from sqlalchemy import delete, func, insert, update
    from sqlalchemy.orm import aliased
    from app.core.errors import PermissionDenied
    from app.domain.parties import Customer
    from app.domain.users import Team
    from app.shared.team_scope import bind_team

    first, second = [Team(code=f"team_0{i}", name=f"工作室{i}") for i in (1, 2)]
    db.add_all([first, second, Customer(customer_no="CUS0000", display_name="待归属")])
    db.flush()
    a, b = first.id, second.id
    teams = select(Team.id).order_by(Team.id)
    bind_team(db, a)
    assert list(db.scalars(teams)) == [a]
    assert list(db.scalars(teams)) == [a]
    bind_team(db, a, organization=True)
    assert list(db.scalars(teams)) == [a, b]
    bind_team(db, b)
    assert list(db.scalars(teams)) == [b]
    bind_team(db, None)
    assert list(db.scalars(teams)) == [a, b]
    bind_team(db, b)
    other = Customer(customer_no="CUS0001", display_name="乙")
    db.add(other)
    db.flush()
    oid = other.id
    bind_team(db, a)
    db.execute(insert(Customer).values(customer_no="CUS0001", display_name="甲"))
    assert db.get(Customer, oid) is None
    assert db.scalar(select(func.count()).select_from(aliased(Customer))) == 1
    assert db.scalar(select(Customer)).team_id == a
    assert db.execute(update(Customer).where(Customer.id == oid).values(note="越界")).rowcount == 0
    assert db.execute(delete(Customer).where(Customer.id == oid)).rowcount == 0
    with pytest.raises(PermissionDenied):
        db.execute(update(Customer).values(team_id=b))
    with pytest.raises(PermissionDenied):
        db.execute(insert(Customer).values(team_id=b, customer_no="CUS0002", display_name="越界"))
    with pytest.raises(PermissionDenied), db.begin_nested():
        db.add(Customer(customer_no="CUS0002", display_name="越界", merged_into_id=oid))
        db.flush()


def test_team_isolation_cached_finance_summary(db: Session):
    """平台管理员复用资金聚合查询时，只能看到当前团队资金账户。"""
    from app.domain.foundation import Pool
    from app.domain.users import Team
    from app.finance.overview.finance_overview import finance_overview_summary
    from app.shared.team_scope import bind_team

    teams = [Team(code=f"team_0{i}", name=f"工作室{i}") for i in (1, 2)]
    db.add_all(teams)
    db.flush()
    keys = [team.id for team in teams]
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    for key in keys:
        bind_team(db, key)
        db.add(Pool(code="P01", name=f"专属账户{key}", is_default=True))
        db.flush()
    for key in [*keys, keys[0]]:
        bind_team(db, key)
        result = finance_overview_summary(db, user=admin)
        assert [item["pool_name"] for item in result["items"]] == [f"专属账户{key}"]


def test_team_guest_invitation_isolated_preview(client, db, monkeypatch):
    """游客码只开放模拟快照，过期、换码和停用均阻止后续访问。"""
    from app.settings.auth import guest
    from app.domain.options import OptionSet
    admin = {"X-Dev-User": "admin"}
    assert client.post("/api/teams", headers=admin, json={"name": "绝不出现在演示中的工作室"}).status_code == 201
    url = "/api/guest/invitation"
    assert client.post(url, headers={"X-Dev-User": "viewer"}, json={"enabled": True}).status_code == 403
    assert client.post(url, json={"enabled": True}).status_code == 401

    def issue():
        result = client.post(url, headers=admin, json={"enabled": True})
        assert result.status_code == 200, result.text
        return result.json()["code"]

    def preview(value):
        return client.post("/api/guest/preview", json={"code": value})

    code = issue()
    assert code not in str(db.scalar(select(OptionSet.options).where(OptionSet.code == "GUEST_INVITATION")))
    assert preview("invalid").status_code == 403
    result = preview(code.lower())
    assert result.status_code == 200, result.text
    assert result.headers["cache-control"] == "no-store"
    data = result.json()
    assert set(data) == {"seconds", "orders"} and 0 < data["seconds"] <= 1800
    rows = data["orders"]
    assert len(rows) == len({row[0] for row in rows}) == 1000
    assert len({row[2] for row in rows if not row[0].startswith("TH")}) == 160
    for prefix, count in (("HS", 600), ("TH", 250), ("DG", 150)):
        group = [row for row in rows if row[0].startswith(prefix)]
        assert len(group) == count and sum(row[5] == "在库" for row in group) == count // 5
        for _, _, _, buy, receipt, status, price in group:
            assert status == ("已售出" if receipt else "在库")
            if prefix == "DG":
                assert buy == 0 and 0 <= receipt <= price
            else:
                assert buy > 0 and price == receipt
    assert "绝不出现在演示中的工作室" not in result.text
    assert client.get("/api/customers", headers={"Authorization": f"Bearer {code}"}).status_code == 401
    new = issue()
    assert preview(code).status_code == 403
    with monkeypatch.context() as ctx:
        ctx.setattr(guest, "time", lambda: 2200000000)
        assert preview(new).status_code == 403
    assert preview(new).json()["orders"] == rows
    assert client.post(url, headers=admin, json={"enabled": False}).status_code == 200
    assert preview(new).status_code == 403


def test_team_public_guest_manager_admin_and_revoke(tmp_path, monkeypatch):
    """公网管理校验正式员工权限、团队、并发版本和旧码，游客端只读。"""
    from pathlib import Path
    import hashlib
    import json
    import time

    root = Path(__file__).resolve().parents[5]
    monkeypatch.syspath_prepend(str(root / "deploy/guest"))
    monkeypatch.syspath_prepend(str(root / "backend/app/settings/auth"))
    import invitations
    import manager
    (tmp_path / "public/assets").mkdir(parents=True)
    monkeypatch.chdir(tmp_path)
    import server
    monkeypatch.setattr(manager, "DIRECTORY", tmp_path)
    monkeypatch.setattr(server, "remaining_seconds", lambda _, code: invitations.remaining_seconds(tmp_path, code))
    legacy = tmp_path / "current.json"
    legacy.write_text(json.dumps({"expires": int(time.time()) + 500, "digest": hashlib.sha256(b"ORIGINAL").hexdigest()}))
    actor = {"id": 7, "role": "VIEWER", "is_active": True, "must_change_password": False}
    teams = [{"id": i, "is_active": True} for i in (1, 2)]
    monkeypatch.setattr(manager, "employee_read", lambda path, auth: {"/api/auth/me": actor, "/api/teams": teams}[path])
    api = TestClient(manager.app)
    visitor = TestClient(server.app)
    def send(team=1, **fields):
        return api.post("/api/guest/public-invitation", json={"team_id": team, **fields})
    def allowed(code):
        return visitor.post("/experience/api/guest/preview", json={"code": code}).status_code == 200
    assert allowed("ORIGINAL")
    assert send().status_code == 403
    api.headers["Authorization"] = "Bearer test-fixture"
    assert send().status_code == 403
    actor["role"] = "ADMIN"
    assert send(3).status_code == 403
    before = send().json()
    assert set(before) == {"revision", "expires"}
    two = send(2, enabled=True, revision=send(2).json()["revision"]).json()
    assert allowed("ORIGINAL") and allowed(two["code"])
    one = send(enabled=True, revision=before["revision"]).json()
    assert allowed(one["code"]) and not allowed("ORIGINAL")
    assert one["code"] not in legacy.read_text()
    assert send(enabled=False, revision=before["revision"]).status_code == 409
    assert send(enabled=False, revision=one["revision"]).status_code == 200
    assert not allowed(one["code"]) and allowed(two["code"])
    teams[1]["is_active"] = False
    assert send(2, enabled=True, revision=two["revision"]).status_code == 403
    assert send(2, enabled=False, revision=two["revision"]).status_code == 200
    assert not allowed(two["code"])


def test_unassigned_login_denies_business_until_assigned(client: TestClient):
    """未归队普通账号禁止访问业务，分配和撤回工作室后旧令牌立即按新范围执行。"""
    admin = {"X-Dev-User": "admin"}
    main = client.post("/api/teams", headers=admin, json={"name": "宜游轩"}).json()
    trial = client.post("/api/teams", headers=admin, json={"name": "测试", "enabled_modules": ["customers"]}).json()
    assert trial["id"] != main["id"]
    user = _create_user(client, username="trial-user", role="OPERATOR")
    assert not user["team_ids"]
    login = client.post("/api/auth/login", json={"username": "trial-user", "password": "password123"}).json()
    assert login["user"]["team_ids"] == []
    assert login["user"]["team_choices"] == []
    changed = client.post("/api/auth/change-password", headers={"Authorization": "Bearer " + login["access_token"]},
                          json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": "Bearer " + changed.json()["access_token"]}
    assert client.get("/api/auth/me", headers=auth).json()["team_ids"] == []
    assert client.get("/api/customers", headers=auth).status_code == 403
    assert client.post("/api/customers", headers=auth, json={"display_name": "未授权"}).status_code == 403
    assert client.get("/api/customers", headers={**auth, "X-Team-Id": str(trial["id"])}).status_code == 403
    assert client.get("/api/customers", headers={**auth, "X-Team-Id": str(main["id"])}).status_code == 403
    url = f"/api/users/{user['id']}"
    for team in (trial, main):
        changed = client.patch(url, headers=admin, json={"team_ids": [team["id"]]})
        assert changed.status_code == 200, changed.text
        assert client.get("/api/auth/me", headers=auth).json()["team_ids"] == [team["id"]]
        assert client.get("/api/customers", headers=auth).status_code == 200
    assert client.get("/api/customers", headers={**auth, "X-Team-Id": str(trial["id"])}).status_code == 403
    assert client.patch(url, headers=admin, json={"team_ids": []}).status_code == 200
    assert client.get("/api/customers", headers=auth).status_code == 403


def test_unassigned_super_admin_defaults_to_primary_workspace(client: TestClient):
    """超级管理员未归队时默认写入宜游轩，可显式切换，账号不被自动分组。"""
    admin = {"X-Dev-User": "admin"}
    main = client.post("/api/teams", headers=admin, json={"name": "宜游轩"}).json()
    other = client.post("/api/teams", headers=admin, json={"name": "测试"}).json()
    _create_user(client, username="root-test", role="CUSTOM_SUPER_ADMIN")
    token = _login(client, "root-test", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": "Bearer " + token},
                          json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": "Bearer " + changed.json()["access_token"]}
    assert client.get("/api/auth/me", headers=auth).json()["team_ids"] == []
    created = client.post("/api/customers", headers=auth, json={"display_name": "默认工作室客户"})
    assert created.status_code == 201, created.text
    path = "/api/customers/" + str(created.json()["customer"]["id"])
    assert client.get(path, headers={**auth, "X-Team-Id": str(main["id"])}).status_code == 200
    assert client.get(path, headers={**auth, "X-Team-Id": str(other["id"])}).status_code == 404


def _organization_delegate(client: TestClient, permissions: list[str]):
    admin = {"X-Dev-User": "admin"}
    first, second = [client.post("/api/teams", headers=admin, json={"name": name}).json()["id"]
                     for name in ("甲工作室", "乙工作室")]
    role = client.post("/api/roles", headers=admin, json={"name": "委派管理", "permissions": permissions}).json()
    created = client.post("/api/users", headers=admin, json={
        "display_name": "甲组受托人", "username": "org-member", "password": "password123",
        "team_ids": [first], "owner_scope": "ALL", "role": role["code"],
    })
    assert created.status_code == 201, created.text
    token = _login(client, "org-member", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"},
                          json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    return first, second, {"Authorization": "Bearer " + changed.json()["access_token"]}


@pytest.mark.parametrize("active", [True, False])
def test_delegated_role_management_counts_assignments_across_teams(client, headers, active):
    """全局角色的在职和已停用引用均阻止受托编辑、停用及删除。"""
    _, second, delegated = _organization_delegate(client, ["role.manage", "role.delete", "role.status", "release.read"])
    data = {"name": "乙组使用", "permissions": ["release.read"]}
    code = client.post("/api/roles", headers=headers, json=data).json()["code"]
    employee = client.post("/api/users", headers=headers, json={
        "display_name": "乙组成员", "username": "org-other", "password": "password123",
        "team_ids": [second], "role": code,
    }).json()
    if not active:
        response = client.patch(f"/api/users/{employee['id']}", headers=headers, json={"is_active": False})
        assert response.status_code == 200, response.text
    admin_roles = client.get("/api/roles", headers=headers).json()
    assert next(role for role in admin_roles if role["code"] == code)["user_count"] == 1
    visible = client.get("/api/roles", headers=delegated)
    assert visible.status_code == 200 and code not in {role["code"] for role in visible.json()}
    path = f"/api/roles/{code}"
    assert client.put(path, headers=delegated, json={**data, "name": "修改"}).status_code == 403
    assert client.patch(path + "/status", headers=delegated, json={"is_active": False}).status_code == 403
    assert client.delete(path, headers=delegated).status_code == 403
    retained = next(role for role in client.get("/api/roles", headers=headers).json() if role["code"] == code)
    assert retained["name"] == "乙组使用" and retained["is_active"] and retained["user_count"] == 1


def test_delegated_creation_requires_explicit_workspace_assignment(client, headers):
    """受托建号不消耗团队名额，首次改密后等待管理员分配工作室。"""
    first, _, delegated = _organization_delegate(client, ["user.manage", "customer.read"])
    role = client.post("/api/roles", headers=headers, json={"name": "客户查看", "permissions": ["customer.read"]}).json()
    result = client.post("/api/users", headers=delegated, json={
        "display_name": "待分配", "username": "new-member", "password": "password123", "role": role["code"],
    })
    assert result.status_code == 201, result.text
    user = result.json()
    assert user["team_ids"] == user["pool_ids"] == [] and user["owner_scope"] == "SELF"

    def member_count():
        return next(team["member_count"] for team in client.get("/api/teams", headers=headers).json() if team["id"] == first)

    assert member_count() == 1
    token = _login(client, "new-member", "password123")
    changed = client.post("/api/auth/change-password", headers={"Authorization": f"Bearer {token}"},
                          json={"old_password": "password123", "new_password": "password456"})
    assert changed.status_code == 200, changed.text
    auth = {"Authorization": "Bearer " + changed.json()["access_token"]}
    assert client.get("/api/customers", headers=auth).status_code == 403
    assigned = client.patch(f"/api/users/{user['id']}", headers=headers, json={"team_ids": [first]})
    assert assigned.status_code == 200 and member_count() == 2
    assert client.get("/api/customers", headers=auth).status_code == 200


def test_deactivation_requires_all_owned_orders_even_outside_current_membership(client, db, headers):
    """停用跨组检查进行中和分期订单，按组交接或保留，同号订单的审计分别归档。"""
    from datetime import date
    from app.domain.trade_models.order import Order
    from app.domain.parties import CustomerLead
    from app.shared.team_scope import bind_team

    first, second, _ = _organization_delegate(client, ["release.read"])
    target = client.post("/api/users", headers=headers, json={
        "display_name": "原负责人", "username": "retire", "password": "password123", "team_ids": [first, second],
    }).json()["id"]
    recipient = client.post("/api/users", headers=headers, json={
        "display_name": "乙组接手人", "username": "receive", "password": "password123", "team_ids": [second], "role": "OPERATOR",
    }).json()["id"]
    restricted = client.post("/api/roles", headers=headers, json={
        "name": "无订单权限", "permissions": ["release.read"],
    }).json()["code"]
    blocked = [client.post("/api/users", headers=headers, json={
        "display_name": name, "username": name, "password": "password123", "team_ids": teams, "role": role,
    }).json()["id"] for name, teams, role in (
        ("fixedfirst", [second, first], "OPERATOR"), ("noread", [second], restricted),
    )]
    path = f"/api/users/{target}"
    # 零订单时旧版交接字段和空数组都不能写入虚假交接信息。
    for stale_fields in ({"handover_user_id": recipient}, {"handover_note": "原单保留"}, {"handovers": []}):
        rejected = client.patch(path, headers=headers, json={"is_active": False, **stale_fields})
        assert rejected.status_code == 422, rejected.text
        assert rejected.json()["details"] == {"active_order_count": 0, "handover_groups": []}
        db.expire_all()
        account = db.get(User, target)
        assert account.is_active and account.handover_user_id is None and account.handover_note is None
    bind_team(db, second, organization=True)
    db.add(Order(order_no="HS0001", order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [target]}, status="INSTALLMENT"))
    db.flush()
    denied = client.patch(path, headers=headers, json={"is_active": False})
    assert denied.status_code == 422, denied.text
    initial, = denied.json()["details"]["handover_groups"]
    assert initial["team_id"] == second and initial["active_order_count"] == 1
    unconfirmed = client.patch(path, headers=headers, json={
        "is_active": False, "handovers": [{"team_id": second, "handover_user_id": recipient}],
    })
    assert unconfirmed.status_code == 422, unconfirmed.text
    assert initial["revision"]
    assert recipient in initial["recipient_ids"]
    assert set(blocked).isdisjoint(initial["recipient_ids"])
    for invalid_id in blocked:
        rejected = client.patch(path, headers=headers, json={"is_active": False, "handovers": [{
            "team_id": second, "expected_revision": initial["revision"], "handover_user_id": invalid_id,
        }]})
        assert rejected.status_code == 422 and db.get(User, target).is_active
    assert client.patch(path, headers=headers, json={"is_active": False, "handover_note": "仅检查本组"}).status_code == 422
    # 人员调组不改变旧单归属，旧工作室仍须处理。
    assert client.patch(path, headers=headers, json={"team_ids": [first]}).status_code == 200
    bind_team(db, first, organization=True)
    db.add(Order(order_no="HS0001", order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [target]}, status="ACTIVE"))
    db.add(CustomerLead(lead_no="REQ0001", followup_user_id=target, request_type="FIND_ACCOUNT", target="待办"))
    db.flush()
    denied = client.patch(path, headers=headers, json={"is_active": False})
    assert denied.status_code == 422 and denied.json()["details"]["active_order_count"] == 2
    groups = denied.json()["details"]["handover_groups"]
    revisions = {group["team_id"]: group["revision"] for group in groups}
    assert revisions[second] == initial["revision"]
    keep = {"team_id": first, "expected_revision": revisions[first], "handover_note": "核对后原单保留"}
    move = {"team_id": second, "expected_revision": revisions[second], "handover_user_id": recipient}
    for invalid in ([move], [keep, keep], [keep, {**move, "handover_note": "矛盾"}],
                    [keep, {"team_id": second, "expected_revision": revisions[second], "handover_note": "  "}],
                    [{"team_id": first, "expected_revision": revisions[first], "handover_user_id": recipient}, move]):
        rejected = client.patch(path, headers=headers, json={"is_active": False, "handovers": invalid})
        assert rejected.status_code == 422, rejected.text
        db.expire_all()
        assert db.get(User, target).is_active
        assert db.scalar(select(CustomerLead.followup_user_id)) == target
        assert db.scalar(select(Order)).business_operator_ids[0] == target
    # 打开弹窗后新增订单、同笔数换单都不能沿用原确认。旧单和待办不得提前变更。
    original = db.scalar(select(Order))
    replacement = Order(order_no="HS0002", order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [target]})
    db.add(replacement)
    for count, status in ((2, "ACTIVE"), (1, "COMPLETED")):
        original.status = status
        db.flush()
        stale = client.patch(path, headers=headers, json={"is_active": False, "handovers": [keep, move]})
        assert stale.status_code == 422, stale.text
        fresh = {g["team_id"]: g for g in stale.json()["details"]["handover_groups"]}
        assert fresh[first]["active_order_count"] == count and fresh[first]["revision"] != revisions[first]
        assert fresh[second]["revision"] == revisions[second]
        assert db.get(User, target).is_active and db.scalar(select(CustomerLead.followup_user_id)) == target
        assert db.scalar(select(AuditLog.id).where(AuditLog.action == AuditAction.USER_HANDOVER.value)) is None
    keep["expected_revision"] = fresh[first]["revision"]
    response = client.patch(path, headers=headers, json={"is_active": False, "handovers": [keep, move]})
    assert response.status_code == 200 and response.json()["is_active"] is False, response.text
    db.expire_all()
    assert db.scalar(select(CustomerLead)).followup_user_id is None
    for key, owner in ((first, target), (second, recipient)):
        bind_team(db, key, organization=True)
        assert db.scalar(select(Order)).business_operator_ids[0] == owner
        audits = db.scalars(select(AuditLog).where(AuditLog.action == AuditAction.USER_HANDOVER.value)).all()
        assert len(audits) == 1 and audits[0].entity_id == ("HS0002" if key == first else "HS0001")
        assert audits[0].before_json["business_responsible_ids"] == [target] and audits[0].after_json["business_responsible_ids"] == [owner]
        if key == first:
            assert audits[0].reason == "核对后原单保留"


def test_delegated_deactivation_with_orders_requests_admin_without_details(client, db, headers):
    """有在途订单时委派启停不获得交接权，也不返回跨组订单信息。"""
    from datetime import date
    from app.domain.trade_models.order import Order
    from app.shared.team_scope import bind_team

    first, _, delegated = _organization_delegate(client, ["user.status", "release.read"])
    role = client.post("/api/roles", headers=headers, json={"name": "成员岗位", "permissions": ["release.read"]}).json()
    target = client.post("/api/users", headers=headers, json={
        "display_name": "本组成员", "username": "staff", "password": "password123", "team_ids": [first], "role": role["code"],
    }).json()["id"]
    bind_team(db, first, organization=True)
    db.add(Order(order_no="HS0001", order_type="HS", trade_date=date.today(), form_extra={"business_responsible_ids": [target]}))
    db.flush()
    path = f"/api/users/{target}"
    denied = client.patch(path, headers=delegated, json={"is_active": False})
    assert denied.status_code == 422 and "联系管理员" in denied.json()["message"], denied.text
    assert not denied.json().get("details")
    denied = client.patch(path, headers=delegated, json={
        "is_active": False, "handovers": [{"team_id": first, "handover_note": "自行保留"}],
    })
    assert denied.status_code == 403
    assert db.get(User, target).is_active and db.scalar(select(Order)).business_operator_ids[0] == target


def test_cross_team_profile_change_preserves_pool_and_checks_new_grants(client, db, headers):
    """机构管理员可跨工作室改名，主动修改账户时仍按当前工作室检查。"""
    from app.domain.foundation import Pool
    from app.domain.users import Team
    from app.shared.team_scope import bind_team

    first, second = [Team(code=f"team_0{i}", name=f"工作室{i}") for i in (1, 2)]
    db.add_all([first, second])
    db.flush()
    first_id, second_id = first.id, second.id
    bind_team(db, second_id, organization=True)
    original, extra = [Pool(code=f"POOL_{i}", name=f"乙组账户{i}") for i in (1, 2)]
    db.add_all([original, extra])
    db.flush()
    original_id, extra_id = original.id, extra.id
    user = client.post("/api/users", headers={**headers, "X-Team-Id": str(second_id)}, json={
        "display_name": "业务员", "username": "member-b", "password": "password123",
        "team_ids": [second_id], "pool_ids": [original_id],
    }).json()
    admin = {**headers, "X-Team-Id": str(first_id)}
    path = f"/api/users/{user['id']}"
    renamed = client.patch(path, headers=admin, json={"display_name": "新名字", "expected_revision": user["revision"]})
    assert renamed.status_code == 200 and renamed.json()["display_name"] == "新名字"
    assert renamed.json()["pool_ids"] == [original_id]
    rejected = client.patch(path, headers=admin, json={"pool_ids": [extra_id]})
    assert rejected.status_code == 422 and rejected.json()["message"] == "资金账户不存在"
    assert db.get(User, user["id"]).pool_ids == [original_id]
