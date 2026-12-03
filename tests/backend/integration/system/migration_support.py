from __future__ import annotations

import os
import random
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

import pytest
from sqlalchemy import create_engine, inspect
from sqlalchemy.engine import Engine
import _repo

def _backend_root() -> Path:
    # mutmut 会把测试复制到 mutants/ 嵌套下，导致 parents[2] 错位到 mutants 根；
    # 向上找含 alembic.ini 的目录作为真正的 backend 根（正常环境下第一轮即命中，行为不变）。
    p = Path(__file__).resolve()
    for cand in (p, *p.parents):
        if (cand / "alembic.ini").exists():
            return cand
    return _repo.BACKEND_DIR

BACKEND_DIR = _backend_root()

def _alembic(env: dict[str, str], *args: str) -> subprocess.CompletedProcess[str]:
    merged = {**os.environ, **env}
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=BACKEND_DIR,
        env=merged,
        capture_output=True,
        text=True,
        check=False,
    )

def _probe_db_name() -> str:
    return f"heijin_mig_probe_{os.getpid()}_{random.randint(0, 9_999_999)}"

def _admin_engine() -> Engine:
    from app.core.settings import get_settings

    base = get_settings().alembic_url
    return create_engine(base, isolation_level="AUTOCOMMIT")

def _template_db_name() -> str:
    """xdist 下每个 worker 一个独立模板库；串行时保持原名，行为零变化。

    固定名 `heijin_erp_migration_tpl` 会被 4 个 worker 的会话级 fixture 同时
    DROP+CREATE，互相拆台（实测 -n4 时 7 个迁移用例报库被 drop）。加 worker
    后缀与 conftest 的 `heijin_erp_test_gwN` 隔离策略一致。
    """
    worker = os.environ.get("PYTEST_XDIST_WORKER")
    return f"heijin_erp_migration_tpl_{worker}" if worker else "heijin_erp_migration_tpl"

@pytest.fixture(scope="session")
def _migration_template() -> str:
    """会话级模板库：整个会话只跑一次 `alembic upgrade head`。

    [2026-11-03 提速] 原实现每个用例都 `CREATE DATABASE` 并**起子进程**跑一次
    `alembic upgrade head`（Python 解释器启动 + 加载整个 app 是主要成本），单次
    中位 2.1s，13 个用例合计约 28s，占全量 117s 的 24%。

    改为 PG 的文件级拷贝 `CREATE DATABASE ... TEMPLATE`：隔离语义不变（每个用例
    仍是自己的独立库，drop 后即消失），建库降到百毫秒级。需要真跑迁移的用例
    （`test_upgrade_is_repeatable` / `test_downgrade_and_upgrade_roundtrip`）
    仍对拷贝出来的库自己调 `_alembic`，不受影响。
    """
    from app.core.settings import get_settings

    template_db = _template_db_name()
    base = get_settings().alembic_url
    parsed = urlparse(base)
    admin = _admin_engine()
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f'DROP DATABASE IF EXISTS "{template_db}" WITH (FORCE)')
            conn.exec_driver_sql(f'CREATE DATABASE "{template_db}"')
    finally:
        admin.dispose()

    target = base.replace(f"/{parsed.path.lstrip('/')}", f"/{template_db}")
    env = {"DATABASE_URL": target, "APP_ENV": "development"}
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr

    yield template_db

    admin = _admin_engine()
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f'DROP DATABASE IF EXISTS "{template_db}" WITH (FORCE)')
    finally:
        admin.dispose()

def _provision_probe_db(template: str | None) -> tuple[str, dict[str, str]]:
    """从模板拷贝或创建空的隔离临时库。"""
    from app.core.settings import get_settings

    base = get_settings().alembic_url
    parsed = urlparse(base)
    db_name = _probe_db_name()
    admin = _admin_engine()
    try:
        with admin.connect() as conn:
            suffix = f' TEMPLATE "{template}"' if template else ""
            conn.exec_driver_sql(f'CREATE DATABASE "{db_name}"{suffix}')
    finally:
        admin.dispose()

    target = base.replace(f"/{parsed.path.lstrip('/')}", f"/{db_name}")
    env = {"DATABASE_URL": target, "APP_ENV": "development"}
    return target, env

def _drop_probe_db(target: str) -> None:
    parsed = urlparse(target)
    db_name = parsed.path.lstrip("/")
    admin = _admin_engine()
    try:
        with admin.connect() as conn:
            conn.exec_driver_sql(f'DROP DATABASE "{db_name}" WITH (FORCE)')
    finally:
        admin.dispose()

@pytest.fixture()
def migration_db(_migration_template: str):
    """临时 PG 库：从会话级模板库拷贝（结构已在 head），teardown 时强制删除。

    返回 (engine, target_url, env) —— engine 用于内省；target_url/env 用于二次迁移。
    """
    target, env = _provision_probe_db(_migration_template)
    engine = create_engine(target)
    try:
        yield engine, target, env
    finally:
        engine.dispose()
        _drop_probe_db(target)

@pytest.fixture()
def migration_0001_db():
    """独立空库真实执行 0001，供测试真实的 0001→0002 升级。"""
    target, env = _provision_probe_db(None)
    engine = create_engine(target)
    try:
        result = _alembic(env, "upgrade", "0001")
        assert result.returncode == 0, result.stdout + result.stderr
        yield engine, env
    finally:
        engine.dispose()
        _drop_probe_db(target)

def _check_clauses(engine: Engine, table: str) -> str:
    """汇总某张表的 CHECK 约束定义文本（跨方言：SQLAlchemy inspector）。"""
    checks = inspect(engine).get_check_constraints(table)
    return " ".join(c.get("sqltext") or "" for c in checks)

def _column_names(engine: Engine, table: str) -> set[str]:
    return {c["name"] for c in inspect(engine).get_columns(table)}

def _unique_index_names(engine: Engine, table: str) -> set[str]:
    return {i["name"] for i in inspect(engine).get_indexes(table) if i.get("unique")}
