"""CORE-01 core 基础设施契约测试（money / numbering / errors / security / settings / database）。

既有 test_money.py / test_numbering.py / test_settings.py 已覆盖金额量化与编号分配主路径；
本文件补各模块的兼容别名、类型装饰器、越界与解析失败分支、JWT 全失败分支、
作用域判定、env 定位与 URL 派生、engine 生命周期与 `get_db` 事务边界。
"""
from __future__ import annotations

import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from app.core import database, settings as settings_module
from app import api
from app.core.errors import AppError, ErrorCode, TokenExpired, Validation
from app.core.money import Amount
from app.core.ratelimit import RateLimiter
from app.shared.numbering import allocate_number
from app.core.security import ROLE_ADMIN, ROLE_OPERATOR, AuthError, CurrentUser, user_from_payload
from app.core.tokens import decode_token, hash_password, verify_password
from app.shared.scope import (
    owner_scope_filter,
    owner_scope_ids,
)
from app.domain.foundation import DocumentSequence

pytestmark = pytest.mark.db


# ------------------------------------------------------------------ money
class TestMoneyHelpers:
    def test_amount_type_decorator_edges(self):
        column_type = Amount()
        assert column_type.python_type is not None  # 91：ORM 声明用
        assert column_type.process_bind_param(None, None) is None  # 95
        assert float(column_type.process_bind_param("12.34", None)) == 12.34


# ------------------------------------------------------------------ numbering
class TestNumberingGuards:
    def test_sequence_padding_and_current_value_are_valid_in_database(self, seeded_db):
        seeded_db.add(
            DocumentSequence(
                sequence_key="INVALID_PADDING", prefix="IP", padding=0,
                current_value=0,
            )
        )
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

        seeded_db.add(DocumentSequence(sequence_key="LARGE_SEQUENCE", prefix="OF", padding=4, current_value=1_000_000))
        seeded_db.flush()
        seeded_db.rollback()

        seeded_db.add(
            DocumentSequence(
                sequence_key="INVALID_CURRENT", prefix="IC", padding=4,
                current_value=-1,
            )
        )
        with pytest.raises(IntegrityError):
            seeded_db.flush()
        seeded_db.rollback()

    def test_allocation_uninitialized_sequence_rejected(self, seeded_db):
        with pytest.raises(Validation) as exc:
            allocate_number(seeded_db, "NO_SUCH_KEY")
        assert "尚未初始化" in str(exc.value)

    def test_sequence_api_and_format_expand_past_padding(self, seeded_db, seeded_client, headers):
        from app.shared.numbering import format_next_number
        seeded_db.add(DocumentSequence(sequence_key="FULL_KEY", prefix="FK", padding=4, current_value=9999))
        seeded_db.flush()
        response = seeded_client.get("/api/sequences", headers=headers)
        assert response.status_code == 200
        assert next(item["next_number"] for item in response.json() if item["sequence_key"] == "FULL_KEY") == "FK10000"
        assert format_next_number(sequence_key="CASHFLOW_OUT", prefix="ZC", padding=5, current_value=99999) == "ZC100000"

    def test_like_contains_escapes_wildcards(self):
        """LIKE 元字符必须转义：下划线是单字符通配、百分号是全量通配。"""
        from app.core.like_pattern import like_contains

        # 下划线：游戏账号/微信号常含，未转义会误匹配 abcX123
        pattern, escape = like_contains("  abc_123  ")
        assert (pattern, escape) == (r"%abc\_123%", "\\")
        # 百分号：未转义会命中全表
        assert like_contains("50%")[0] == r"%50\%%"
        # 反斜杠自身先转义，避免破坏后续转义序列
        assert like_contains(r"a\b")[0] == r"%a\\b%"
        # 普通关键词不受影响
        assert like_contains(" 王者 ")[0] == "%王者%"

    def test_order_type_is_the_single_source_for_business_codes(self):
        """业务类型 HS/TH/DG 只有 OrderType 一处定义（2026-11-29 消除散落硬编码）。"""
        from app.domain.enums import OrderType
        from app.shared.forms.form_field_rules import BUSINESS_RESPONSIBLE_ORDER_TYPES

        assert OrderType.values() == ("HS", "TH", "DG")
        assert set(OrderType.values()) == BUSINESS_RESPONSIBLE_ORDER_TYPES
        for code in OrderType.values():
            assert OrderType(code).value == code


# ------------------------------------------------------------------ errors
class TestErrorHelpers:
    def test_http_status_override_is_kept(self):
        error = AppError("自定义状态", http_status=418)
        assert error.http_status == 418
        assert error.to_payload()["message"] == "自定义状态"

    def test_framework_http_errors_use_v1_error_shape(self, seeded_client):
        for response, expected_code in (
            (
                seeded_client.get("/api/does-not-exist"),
                ErrorCode.RESOURCE_NOT_FOUND,
            ),
            (seeded_client.post("/api/health"), ErrorCode.METHOD_NOT_ALLOWED),
        ):
            payload = response.json()
            assert payload["code"] == expected_code
            assert payload["message"]
            assert payload["details"] == {}
            assert "detail" not in payload


# ------------------------------------------------------------------ security
class TestSecurityScopes:
    def test_permission_combinators(self):
        admin = CurrentUser.build(id=1, username="admin", roles=[ROLE_ADMIN])
        assert admin.has_any(["customer.read", "no.such.perm"]) is True
        assert admin.has_any(["no.such.perm"]) is False

    def test_permission_dependency(self):
        import asyncio

        from app.core.errors import PermissionDenied
        from app.settings.auth.session import require_permissions

        admin = CurrentUser.build(id=1, username="admin", roles=[ROLE_ADMIN])
        codes = ("customer.read", "no.such.perm")
        assert asyncio.run(require_permissions(*codes, require_all=False).dependency(admin)) is admin
        with pytest.raises(PermissionDenied) as denied:
            asyncio.run(require_permissions(*codes).dependency(admin))
        assert denied.value.details["missing"] == ["no.such.perm"]
        with pytest.raises(PermissionDenied):
            asyncio.run(require_permissions("no.such.perm", require_all=False).dependency(admin))

    def test_build_rejects_unknown_role(self):
        """未知角色必须 fail-fast，不得静默降级为零权限用户（审查模式 4）。"""
        import pytest

        with pytest.raises(ValueError, match="未知角色"):
            CurrentUser.build(id=9, username="x", roles=["GHOST_ROLE"])

    def test_owner_scope_ids_self_and_team(self, seeded_db):
        from app.domain.users import Team, User

        admin = CurrentUser.build(id=1, username="admin", roles=[ROLE_ADMIN])
        assert owner_scope_ids(seeded_db, admin) is None  # ALL 作用域不过滤

        self_scoped = CurrentUser.build(
            id=9, username="operator", roles=[ROLE_OPERATOR], owner_scope="SELF"
        )
        assert owner_scope_ids(seeded_db, self_scoped) == {9}

        team = Team(code="scope", name="可见范围组")
        seeded_db.add(team)
        seeded_db.flush()
        team_scoped = CurrentUser.build(
            id=9, username="operator", roles=[ROLE_OPERATOR], owner_scope="TEAM",
            team_ids=[team.id],
        )
        seeded_db.add(
            User(
                username="mate", display_name="同事",
                password_hash=hash_password("mate-pwd"),
                role=ROLE_OPERATOR, team_ids=[team.id],
            )
        )
        seeded_db.flush()
        mate_id = seeded_db.scalar(
            select(User.id).where(User.username == "mate")
        )
        assert owner_scope_ids(seeded_db, team_scoped) == {9, mate_id}
        team.is_active = False
        seeded_db.flush()
        assert owner_scope_ids(seeded_db, team_scoped) == {9}
        # 无成员作用域（TEAM 但无 team_ids）退化为仅自己
        lone = CurrentUser.build(
            id=9, username="operator", roles=[ROLE_OPERATOR], owner_scope="TEAM",
            team_ids=[],
        )
        assert owner_scope_ids(seeded_db, lone) == {9}

    def test_owner_scope_filter_none_for_admin(self, seeded_db):
        from app.domain.foundation import Pool

        admin = CurrentUser.build(id=1, username="admin", roles=[ROLE_ADMIN])
        assert owner_scope_filter(Pool.id, admin, seeded_db) is None

    def test_owner_scope_filter_requires_session(self, seeded_db):
        """负责人范围统一要求会话，团队范围不可静默退化。"""
        from app.domain.foundation import Pool

        team = CurrentUser.build(
            id=9, username="operator", roles=[ROLE_OPERATOR], owner_scope="TEAM",
            team_ids=[3],
        )
        with pytest.raises(TypeError, match="session"):
            owner_scope_filter(Pool.id, team)
        lone = CurrentUser.build(
            id=9, username="operator", roles=[ROLE_OPERATOR], owner_scope="SELF",
        )
        predicate = owner_scope_filter(Pool.id, lone, seeded_db)
        assert predicate is not None

    def test_team_scope_only_fetches_users_in_matching_teams(self, seeded_db):
        from sqlalchemy import event
        from app.domain.users import Team, User

        first, second, other = [Team(code=code, name=code) for code in ("group-a", "group-b", "other")]
        seeded_db.add_all([first, second, other])
        seeded_db.flush()
        matched = [
            User(username="scope-match-a", display_name="甲", password_hash="test", role=ROLE_OPERATOR, team_ids=[first.id]),
            User(username="scope-match-b", display_name="乙", password_hash="test", role=ROLE_OPERATOR, team_ids=[second.id, other.id], is_active=False),
        ]
        unrelated = [
            User(username=f"scope-unrelated-{i}", display_name="其他", password_hash="test", role=ROLE_OPERATOR, team_ids=[other.id])
            for i in range(25)
        ]
        seeded_db.add_all(matched + unrelated)
        seeded_db.flush()
        expected = {999999, *(item.id for item in matched)}
        team_user = CurrentUser.build(
            id=999999, username="team", roles=[ROLE_OPERATOR], owner_scope="TEAM", team_ids=frozenset({first.id, second.id}),
        )
        returned_rows = []

        def record(_conn, cursor, statement, _params, _context, _many):
            if " from users " in f" {' '.join(statement.lower().split())} ":
                returned_rows.append(cursor.rowcount)

        connection = seeded_db.connection()
        event.listen(connection, "after_cursor_execute", record)
        try:
            assert owner_scope_ids(seeded_db, team_user) == expected
        finally:
            event.remove(connection, "after_cursor_execute", record)
        assert returned_rows == [2]


class TestTokenGuards:
    def test_malformed_token_rejected(self):
        with pytest.raises(AuthError) as exc:
            decode_token("not-a-jwt")
        assert "登录凭证格式无效" in str(exc.value)

    def test_bad_signature_rejected(self):
        from app.core.tokens import build_access_token

        token = build_access_token(
            CurrentUser.build(id=1, username="admin", roles=[ROLE_ADMIN])
        )
        header, payload, signature = token.split(".")
        tampered = f"{header}.{payload}.{signature[:-4]}xxxx"
        with pytest.raises(AuthError) as exc:
            decode_token(tampered)
        assert "登录凭证校验失败" in str(exc.value)

    @staticmethod
    def _signed_token(header: dict, payload: str | dict) -> str:
        """按当前密钥签出合法签名，让校验走到解析/算法/有效期分支。"""
        import base64
        import json

        def b64(data: bytes) -> str:
            return base64.urlsafe_b64encode(data).rstrip(b"=").decode()

        raw_payload = payload if isinstance(payload, str) else json.dumps(payload)
        head = b64(json.dumps(header).encode())
        body = b64(raw_payload.encode())
        from app.core.settings import get_settings
        from app.core.tokens import _sign

        signature = _sign(f"{head}.{body}", get_settings().jwt_secret_key)
        return f"{head}.{body}.{signature}"

    def test_unparseable_token_rejected(self):
        token = self._signed_token({"alg": "HS256", "typ": "JWT"}, "!!!not-json!!!")
        with pytest.raises(AuthError) as exc:
            decode_token(token)
        assert "无法解析" in str(exc.value)

    def test_non_object_claims_rejected(self):
        token = self._signed_token({"alg": "HS256", "typ": "JWT"}, ["not", "claims"])
        with pytest.raises(AuthError, match="登录凭证内容无效"):
            decode_token(token)

    def test_invalid_exp_claim_rejected(self):
        token = self._signed_token(
            {"alg": "HS256", "typ": "JWT"},
            {"sub": "1", "exp": "not-a-timestamp"},
        )
        with pytest.raises(AuthError, match="登录凭证内容无效"):
            decode_token(token)

    @pytest.mark.parametrize(
        "payload",
        [
            {
                "sub": "7",
                "username": "operator",
                "roles": ["NOT_A_ROLE"],
            },
            {
                "sub": "7",
                "username": "operator",
                "roles": ["VIEWER", 1],
            },
            {
                "sub": "7",
                "username": "operator",
                "roles": "VIEWER",
            },
        ],
    )
    def test_invalid_role_claims_rejected(self, payload):
        with pytest.raises(AuthError, match="登录凭证内容无效"):
            user_from_payload(payload)

    def test_invalid_display_name_claim_rejected(self):
        with pytest.raises(AuthError, match="登录凭证内容无效"):
            user_from_payload(
                {
                    "sub": "7",
                    "username": "operator",
                    "roles": ["VIEWER"],
                    "display_name": 123,
                }
            )

    @pytest.mark.parametrize("jti", [123, [], {}, "   "])
    def test_invalid_jti_claim_rejected(self, jti):
        with pytest.raises(AuthError, match="登录凭证内容无效"):
            user_from_payload(
                {
                    "sub": "7",
                    "username": "operator",
                    "roles": ["VIEWER"],
                    "jti": jti,
                }
            )

    def test_unexpected_algorithm_rejected(self):
        token = self._signed_token(
            {"alg": "none", "typ": "JWT"}, {"sub": "1", "exp": 4102444800}
        )
        with pytest.raises(AuthError) as exc:
            decode_token(token)
        assert "算法不被接受" in str(exc.value)


    def test_token_expires_at_exact_second(self):
        """exp 恰等于当前秒即失效（<= 边界，2026-11-29 用户裁决）。"""
        import time

        now = int(time.time())
        token = self._signed_token(
            {"alg": "HS256", "typ": "JWT"}, {"sub": "1", "exp": now}
        )
        with pytest.raises(TokenExpired):
            decode_token(token)
        expired = self._signed_token(
            {"alg": "HS256", "typ": "JWT"}, {"sub": "1", "exp": 1000000}
        )
        with pytest.raises(TokenExpired):
            decode_token(expired)

    def test_authorization_header_must_be_bearer(self, seeded_client):
        response = seeded_client.get(
            "/api/orders", headers={"Authorization": "Basic abc"}
        )
        assert response.status_code == 401


class TestPasswordGuards:
    def test_short_password_rejected(self):
        with pytest.raises(ValueError) as exc:
            hash_password("short")
        assert "至少需要 8 位" in str(exc.value)

    def test_verify_wrong_password_and_bad_encoding(self):
        encoded = hash_password("correct-horse")
        assert verify_password("wrong-password", encoded) is False
        assert verify_password("correct-horse", "plain$1$x$y") is False  # 296-297
        assert verify_password("correct-horse", "broken") is False  # 302-303


class TestPermissions:
    def test_endpoint_permission_denied_for_viewer(self, seeded_client):
        # 端点级：viewer 无 pool.manage → 403
        response = seeded_client.post(
            "/api/pools",
            json={"code": "TMPVIEW", "name": "越权池"},
            headers={"X-Dev-User": "viewer"},
        )
        assert response.status_code == 403


# ------------------------------------------------------------------ settings
class TestSettingsHelpers:
    def test_locate_env_file_override_and_miss(self, monkeypatch, tmp_path):
        override = tmp_path / "custom.env"
        override.write_text("APP_ENV=test\n")
        monkeypatch.setenv("ERP_ENV_FILE", str(override))
        assert settings_module.locate_env_file() == override

        monkeypatch.delenv("ERP_ENV_FILE", raising=False)
        monkeypatch.setattr(settings_module, "PROJECT_ROOT", tmp_path / "no-root")
        monkeypatch.setattr(settings_module, "BACKEND_DIR", tmp_path / "no-backend")
        assert settings_module.locate_env_file() is None

    def test_alembic_url_is_database_url(self):
        """SQLite 下线后不再有「把相对路径解析成绝对路径」的步骤，两者必须一致。"""
        url = "postgresql+psycopg://erp_app@127.0.0.1:5432/heijin_erp_test"
        settings = settings_module.Settings(database_url=url)
        assert settings.alembic_url == url


# ------------------------------------------------------------------ database
class TestDatabaseLifecycle:
    def test_build_engine_non_sqlite_uses_pool_ping(self, monkeypatch):
        captured: dict[str, object] = {}
        created_engines = []

        def fake_create_engine(url, **kwargs):
            captured["url"] = url
            captured.update(kwargs)
            engine = create_engine("postgresql+psycopg://u:p@h/db")
            created_engines.append(engine)
            return engine

        monkeypatch.setattr(database, "create_engine", fake_create_engine)
        try:
            database.build_engine("postgresql://u:p@h/db")
            assert captured["url"] == "postgresql://u:p@h/db"
            assert captured["pool_pre_ping"] is True
        finally:
            for engine in created_engines:
                engine.dispose()

    def test_session_factory_defaults_to_engine_singleton(self, monkeypatch):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier, Lock
        from time import sleep

        created_engines = []
        created_lock = Lock()

        def slow_build_engine(url=None):
            engine = create_engine("postgresql+psycopg://u:p@h/db")
            with created_lock:
                created_engines.append(engine)
            sleep(0.05)
            return engine

        monkeypatch.setattr(database, "build_engine", slow_build_engine)
        monkeypatch.setattr(database, "_engine", None)
        monkeypatch.setattr(database, "_session_factory", None)
        try:
            for get_instance in (database.get_engine, database.get_session_factory):
                database._engine = None
                database._session_factory = None
                previous_count = len(created_engines)
                start = Barrier(12)

                def get_concurrently(_):
                    start.wait()
                    return get_instance()

                with ThreadPoolExecutor(max_workers=12) as pool:
                    instances = list(pool.map(get_concurrently, range(12)))
                assert len(created_engines) - previous_count == 1
                assert len({id(instance) for instance in instances}) == 1
                if get_instance == database.get_session_factory:
                    assert instances[0].kw["bind"] is created_engines[-1]
        finally:
            for engine in created_engines:
                engine.dispose()

    def test_startup_connections_return_to_pool(self, v1_engine):
        """启动按连接池容量预备至多五条连接，启动后全部归还。"""
        for size in (1, 5, 8):
            engine = create_engine(v1_engine.url, pool_size=size, max_overflow=0, pool_timeout=0.1)
            try:
                database.prepare_startup_connections(engine)
                assert engine.pool.checkedin() == min(5, size)
                assert engine.pool.checkedout() == 0
            finally:
                engine.dispose()

    def test_local_startup_schema_guard(self, v1_engine, monkeypatch, caplog):
        """本地启动只读核对可见表列，缺项阻止启动，生产跳过且连接异常不泄露地址。"""
        from types import SimpleNamespace

        from sqlalchemy.exc import OperationalError

        from app import main

        config = SimpleNamespace(is_development=True)
        monkeypatch.setattr(main, "get_settings", lambda: config)
        main.check_local_schema(v1_engine)
        # 独立连接只看临时模式，模拟未升级的库，不改变共享表。
        engine = create_engine(v1_engine.url, connect_args={"options": "-c search_path=pg_temp"})
        try:
            with engine.begin() as connection:
                connection.execute(text("CREATE TEMP TABLE payroll_items (id integer)"))
            with pytest.raises(RuntimeError) as error:
                main.check_local_schema(engine)
            message = str(error.value)
            assert "缺表" in message and "orders" in message
            assert "缺字段" in message and "payroll_items.recognized_on" in message
            assert "payroll_items.id" not in message and "orders.id" not in message
            assert "alembic" in message and "备份" in message
            assert engine.pool.checkedout() == 0
        finally:
            engine.dispose()

        def unavailable():
            raise OperationalError("private-url", {}, Exception("private-url"))

        offline = SimpleNamespace(connect=unavailable)
        config.is_development = False
        main.check_local_schema(offline)
        assert "结构检查未完成" not in caplog.text
        config.is_development = True
        main.check_local_schema(offline)
        assert "结构检查未完成" in caplog.text and "private-url" not in caplog.text

    def test_get_db_commits_and_rolls_back(self, v1_engine, monkeypatch):
        factory = sessionmaker(
            bind=v1_engine, autoflush=False, autocommit=False, future=True
        )
        monkeypatch.setattr(database, "get_session_factory", lambda: factory)

        committed = database.get_db()
        session = next(committed)
        assert session is not None
        next(committed, None)  # 正常结束 → commit

        failed = database.get_db()
        next(failed)
        with pytest.raises(RuntimeError):
            failed.throw(RuntimeError("boom"))

    def test_describe_engine_exposes_no_secrets(self):
        """健康检查只暴露排障必需项，且 SQLite 字段随通道下线一并移除。"""
        info = database.describe_engine()
        assert info["app_env"]
        assert info["database"]
        assert "sqlite_exists" not in info
        assert "jwt_secret_key" not in info

    def test_get_engine_builds_engine_for_explicit_url(self, v1_engine):
        engine = database.get_engine(v1_engine.url)
        try:
            assert engine is not database._engine
            with engine.connect() as connection:
                assert connection.scalar(text("select 1")) == 1
        finally:
            engine.dispose()

    def test_get_session_factory_builds_for_explicit_url(self, v1_engine):
        previous_factory = database._session_factory
        factory = database.get_session_factory(v1_engine.url)
        assert database._session_factory is previous_factory
        session = factory()
        try:
            assert session.get_bind().url.database == v1_engine.url.database
        finally:
            session.close()

    def test_create_all_is_idempotent_on_existing_schema(self, v1_engine):
        # create_all 已归位到 app.domain.base（访问 Base.metadata，留在 core 会成环）
        from app.domain.base import create_all

        engine = create_all(v1_engine.url)
        try:
            from sqlalchemy import inspect

            assert inspect(engine).has_table("orders")
        finally:
            engine.dispose()


class TestRateLimit:
    def test_custom_rate_limit_window(self, monkeypatch):
        from types import SimpleNamespace

        now = 10.0
        monkeypatch.setattr("app.core.ratelimit.time", SimpleNamespace(monotonic=lambda: now))
        limiter = RateLimiter()
        assert limiter.is_allowed("k", limit=1, window_seconds=5)
        now += 4
        assert not limiter.is_allowed("k", limit=1, window_seconds=5)
        now += 1
        assert limiter.is_allowed("k", limit=1, window_seconds=5)


class TestPayloadValidation:
    def test_user_from_payload_rejects_invalid_claims(self):
        invalid_payloads = [
            {"sub": True, "username": "x"},
            {"sub": 0, "username": "x"},
            {"sub": 1, "username": "  "},
            {"sub": 1, "username": "x", "pool_ids": [1, "bad"]},
            {"sub": 1, "username": "x", "owner_scope": "INVALID"},
        ]
        for payload in invalid_payloads:
            with pytest.raises(AuthError):
                user_from_payload(payload)


# ------------------------------------------------------------------ 应用入口
class TestApiV1Health:
    def test_root_and_health_endpoints(self, client):
        schema = client.app.openapi()["paths"]["/"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
        assert schema["$ref"].endswith("/EngineInfoOut")
        root = client.get("/")
        assert root.status_code == 200, root.text
        assert root.json()["docs"] == "/docs"

        health = client.get("/api/health")
        assert health.status_code == 200, health.text
        assert health.json()["status"] == "ok"
        assert health.json()["database_status"] == "ok"
        # health 契约随 SQLite 通道下线收紧：响应体只剩库无关字段。
        assert "sqlite_pragmas" not in health.json()
        assert "sqlite_exists" not in health.json()

    def test_health_reports_database_unavailable(self, client, monkeypatch):
        class BrokenEngine:
            def connect(self):
                raise RuntimeError("database unavailable")

        monkeypatch.setattr(api, "get_engine", lambda: BrokenEngine())
        response = client.get("/api/health")

        assert response.status_code == 503
        assert response.json() == {
            "status": "error",
            "database_status": "unavailable",
        }


# ----------------------------------------------------- phone 前缀归一化补口
from app.core.phone import normalize_phone  # noqa: E402


class TestPhoneNormalize:
    def test_normalize_phone_prefixes_and_short_numbers(self):
        """手机号前缀及分隔符归一化，保留短号及空值约定。"""
        for raw, expected in (
            ("008613800138000", "13800138000"), ("+86 138-0013-8000", "13800138000"),
            ("8613800138000", "13800138000"), ("8613800138", "8613800138"),
            ("13800138000", "13800138000"), (None, ""),
        ):
            assert normalize_phone(raw) == expected, raw
