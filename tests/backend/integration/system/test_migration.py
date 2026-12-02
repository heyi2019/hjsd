"""MIGRATE-01 T01 / SYS-01-01：单一基线迁移 — 可重复执行、不覆盖旧库、Up/Down 闭环。

SQLite 已于 2026-11 整体下线，本文件全部迁移测试改为在 **PostgreSQL** 上验证：
每次用例向同一 PG 实例申请一个独立的临时库（probe），跑 `alembic upgrade head`，
用 PG 内省断言 schema / 种子数据，teardown 时 `DROP DATABASE ... WITH (FORCE)` 归还。
不触碰 dev / test / release / 生产任何既有库。
"""
from __future__ import annotations

import json
import os
import random
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

import pytest
from sqlalchemy import create_engine, inspect, select, text
from sqlalchemy.engine import Engine
import _repo  # 仓库根解析：向上找 pytest.ini，避免写死 parents[N]

# 本文件自建引擎并实际连接（create_engine + connect），不走 v1_engine 夹具，
# 因此 db 标记无法由夹具依赖派生，必须在此显式声明。守卫 test_db_channel.py
# 会核对：凡是「自建引擎且实际连接」的文件，全部用例都必须带 db 标记。
pytestmark = pytest.mark.db


def test_perf_probe_continues_sampling_after_missing_table(seeded_db, monkeypatch):
    from scripts import perf_probe

    monkeypatch.setattr(perf_probe, "_ID_SOURCES", {
        "missing": "SELECT id FROM nonexistent_perf_probe_table",
        "present": "SELECT 42",
    })
    ids = perf_probe._sample_ids(seeded_db.get_bind().engine)
    assert ids["missing"] == "1"
    assert ids["present"] == "42"


def _backend_root() -> Path:
    # mutmut 会把测试复制到 mutants/ 嵌套下，导致 parents[2] 错位到 mutants 根；
    # 向上找含 alembic.ini 的目录作为真正的 backend 根（正常环境下第一轮即命中，行为不变）。
    p = Path(__file__).resolve()
    for cand in (p, *p.parents):
        if (cand / "alembic.ini").exists():
            return cand
    return _repo.BACKEND_DIR


BACKEND_DIR = _backend_root()

EXPECTED_HEAD = "0009"

EXPECTED_TABLES = {
    "pools",
    "order_type_defs",
    "document_sequences",
    "audit_logs",
    "idempotency_records",
    "alembic_version",
}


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


def test_migration_target_must_be_postgres():
    """迁移目标必须是 PostgreSQL（SQLite 已整体下线）。"""
    from app.core.settings import get_settings

    assert get_settings().alembic_url.startswith("postgresql"), (
        "alembic_url 必须指向 PostgreSQL，SQLite 已不支持"
    )


def test_upgrade_creates_v1_schema_and_seeds(migration_db):
    engine, _target, _env = migration_db
    tables = set(inspect(engine).get_table_names())
    assert EXPECTED_TABLES <= tables
    # 分次结算模型层 11-05 下线：活动基线靠 create_all 按 ORM 建表，
    # 全新库不能再长出这张无人写入的死表。
    assert "rebate_settlements" not in tables

    deposit_columns = _column_names(engine, "deposits")
    assert "deposit_no" not in deposit_columns
    installment_columns = _column_names(engine, "installments")
    assert "account_id" not in installment_columns
    assert "final_period_adjustment" in installment_columns
    event_columns = _column_names(engine, "order_events")
    assert "operator_user_ids" in event_columns
    disposition_columns = {
        c["name"]: (c.get("default"), c.get("server_default"))
        for c in inspect(engine).get_columns("installment_dispositions")
    }
    assert (
        disposition_columns["created_at"][0] is not None
        or disposition_columns["created_at"][1] is not None
    )
    assert (
        disposition_columns["updated_at"][0] is not None
        or disposition_columns["updated_at"][1] is not None
    )
    rebate_columns = _column_names(engine, "rebate_records")
    assert "rebate_no" in rebate_columns
    assert "operator_user_ids" in rebate_columns
    assert "expected_on" not in rebate_columns
    assert "rebate_group_no" not in rebate_columns
    rebate_source = next(
        c for c in inspect(engine).get_columns("rebate_records") if c["name"] == "source_order_id"
    )
    assert rebate_source["nullable"] is False

    with engine.connect() as connection:
        legacy_rebate_action_fields = connection.execute(
            text(
                "SELECT COUNT(*) FROM order_form_fields "
                "WHERE order_type_code IN ('REBSETTLE', 'REBREVERSE', 'REBATEVOID')"
            )
        ).scalar_one()
        assert legacy_rebate_action_fields == 0

        # 库存唯一索引必须是业务键（KU_+5），旧 uq_stocks_inventory_no 已退役。
        assert "uq_stocks_inventory_no" not in _unique_index_names(engine, "stocks")

        account_columns = _column_names(engine, "stocks")
        assert "inventory_no" not in account_columns
        assert "risk_level" not in account_columns
        assert "region" not in account_columns
        assert "channels" not in account_columns

        type_columns = _column_names(engine, "order_type_defs")
        assert "is_zero_principal" in type_columns
        assert "capital_type" not in type_columns
        pool_columns = _column_names(engine, "pools")
        assert "is_default" in pool_columns

        # 资金流水 CHECK：INTERNAL 必须绑定 TRANSFER 来源（跨方言只看约束语义）。
        cashflow_clause = _check_clauses(engine, "cashflow")
        assert "INTERNAL" in cashflow_clause
        assert "source_type" in cashflow_clause
        assert "IS NOT NULL" in cashflow_clause

        pools = {row[0] for row in connection.execute(text("SELECT code FROM pools"))}
        assert pools == set()
        assert connection.execute(text("SELECT COUNT(*) FROM game_type_options")).scalar_one() == 0
        option_sets = dict(connection.execute(text("SELECT code, options FROM option_sets")).all())
        for code in ("INTERMEDIARY_PLATFORM", "CUSTOMER_SOURCE", "SUPPLIER_SOURCE", "STUDIO_EXPENSE_ITEM", "STUDIO_EXPENSE_POOL",
                     "INTERMEDIARY_TYPE", "COMPENSATION_TYPE", "REFUND_RESPONSIBILITY", "QUALITY_SEVERITY"):
            assert option_sets[code] == [], code
        fields = {(row[0], row[1]): row[2] for row in connection.execute(
            text("SELECT order_type_code, field_key, options FROM order_form_fields")
        )}
        for key in (("CONSIGN", "platform_ids"), ("CUSTOMER", "game_category"), ("DG", "dg_customer_source"),
                    ("HS", "customer_source"), ("TH", "supplier_source")):
            assert fields[key] == [], key

        types = {row[0] for row in connection.execute(text("SELECT code FROM order_type_defs"))}
        assert types == {"HS", "TH", "DG"}


        sequences = {
            row[0] for row in connection.execute(text("SELECT sequence_key FROM document_sequences"))
        }
        assert {"ORDER_HS", "ORDER_TH", "ORDER_DG", "CUSTOMER", "COUNTERPARTY"} <= sequences
        # EVENT/REBATE 仍禁止。
        assert {"EVENT", "REBATE"}.isdisjoint(sequences)
        # 2026-10-28 裁决：资金流水按方向独立编号（支出 ZC+五位 / 收入 SR+五位），CF 共用域退役。
        assert connection.execute(
            text(
                "SELECT sequence_key || '=' || prefix || '=' || padding FROM document_sequences "
                "WHERE sequence_key IN ('CASHFLOW_OUT', 'CASHFLOW_IN') ORDER BY sequence_key"
            )
        ).fetchall() == [("CASHFLOW_IN=SR=5",), ("CASHFLOW_OUT=ZC=5",)]
        assert {"CASHFLOW"}.isdisjoint(sequences)


def test_postgres_alembic_version_storage_allows_long_revision_ids():
    """PostgreSQL 迁移版本名超过 Alembic 默认 32 字符时仍能写入版本表。"""
    env_source = (BACKEND_DIR / "alembic" / "env.py").read_text(encoding="utf-8")
    assert "VARCHAR(64)" in env_source


def test_order_cancel_amount_is_incoming_finance_flow(migration_db):
    """取消的冲销金额应记录为退款入账，而非原始支出。"""
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        row = connection.execute(
            text(
                "SELECT section, flow_direction FROM order_form_fields "
                "WHERE order_type_code = 'ORDERCANC' AND field_key = 'cancel_amount'"
            )
        ).one()
    assert row.section == "FINANCE"
    assert row.flow_direction == "IN"


def test_consignment_platform_field_is_operation_section(migration_db):
    """寄售平台登记属于账号运营动作，不应归到交付板块。"""
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        section = connection.execute(
            text(
                "SELECT section FROM order_form_fields "
                "WHERE order_type_code = 'CONSIGN' AND field_key = 'platform_ids'"
            )
        ).scalar_one()
    assert section == "OPERATION"


def test_refund_form_is_reframed_as_cash_outflow(migration_db):
    """资金收支表单保留当前基线中的责任方、日期和固定支出流向。"""
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT field_key, field_type, is_active, options FROM order_form_fields "
                "WHERE order_type_code = 'REFUND'"
            )
        ).fetchall()
        by_key = {r[0]: r for r in rows}
        assert "refund_responsibility" in by_key, "应保留 责任方 字段"
        assert by_key["refund_responsibility"][2] == 0, "refund_responsibility 应停用"
        assert "occurred_on" in by_key, "应新增 发生日期 字段"
        assert by_key["occurred_on"][1] == "DATE", "发生日期 应为 DATE 类型"
        assert "direction" in by_key, "应新增 资金流向 字段"
        direction_opts = by_key["direction"][3]
        direction_opts = direction_opts if isinstance(direction_opts, list) else json.loads(direction_opts)
        assert any(o.get("value") == "OUT" for o in direction_opts), "资金流向 应为支出(OUT)"


def test_upgrade_is_repeatable(migration_db):
    """验收要求：迁移可重复执行，且第二次不重复插种子。"""
    engine, target, env = migration_db
    second = _alembic(env, "upgrade", "head")
    assert second.returncode == 0, second.stdout + second.stderr

    with engine.connect() as connection:
        pool_count = connection.execute(text("SELECT COUNT(*) FROM pools")).scalar()
        type_count = connection.execute(text("SELECT COUNT(*) FROM order_type_defs")).scalar()
    assert (pool_count, type_count) == (0, 3)



def test_adds_idempotency_storage_to_existing_database_without_reseeding(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE IF EXISTS idempotency_records"))
        connection.execute(text("UPDATE order_type_defs SET description = '现有自定义说明' WHERE code = 'HS'"))

    for _ in range(2):
        result = subprocess.run(
            [sys.executable, "-m", "scripts.ensure_idempotency_records", "--apply"],
            cwd=BACKEND_DIR, env={**os.environ, **env}, capture_output=True, text=True, check=False,
        )
        assert result.returncode == 0, result.stdout + result.stderr

    keys = inspect(engine).get_unique_constraints("idempotency_records")
    assert any(key["column_names"] == ["user_id", "scope", "key"] for key in keys)
    with engine.connect() as connection:
        description = connection.scalar(text("SELECT description FROM order_type_defs WHERE code = 'HS'"))
        assert description == "现有自定义说明"


def test_reconciliation_exact_difference_migration_preserves_existing_record(migration_db):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import Session
    from app.domain.users import User
    from app.finance.reconciliation.create import create_reconciliation
    from app.settings.field_definitions.pools import create_pool

    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(User(username="pytest", display_name="测试员工", password_hash="test", role="ADMIN", owner_scope="ALL", is_active=True))
        session.flush()
        pool = create_pool(session, name="对账迁移账户", actor="pytest")
        item = create_reconciliation(session, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
                                     account_label="测试账户", statement_balance=Decimal("0.30"), actor="pytest", reason="差额")
        item_id = item.id
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE reconciliations DROP CONSTRAINT ck_reconciliations_difference_matches_balances"))
        connection.execute(text("ALTER TABLE reconciliations ADD CONSTRAINT ck_reconciliations_difference_matches_balances CHECK (abs(difference - (statement_balance - system_balance)) <= 0.005)"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        row = connection.execute(text("SELECT system_balance, statement_balance, difference FROM reconciliations WHERE id=:id"), {"id": item_id}).one()
        assert tuple(row) == (Decimal("0.00"), Decimal("0.30"), Decimal("0.30"))
        constraint = connection.scalar(text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conrelid='reconciliations'::regclass AND conname='ck_reconciliations_difference_matches_balances'"))
        assert "0.005" not in constraint
    with pytest.raises(IntegrityError):
        with engine.begin() as connection:
            connection.execute(text("UPDATE reconciliations SET difference = difference + 0.01 WHERE id=:id"), {"id": item_id})


def test_reconciliation_exact_difference_migration_rejects_inconsistent_history(migration_db):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.domain.users import User
    from app.finance.reconciliation.create import create_reconciliation
    from app.settings.field_definitions.pools import create_pool

    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(User(username="pytest", display_name="测试员工", password_hash="test", role="ADMIN", owner_scope="ALL", is_active=True))
        session.flush()
        pool = create_pool(session, name="历史差额账户", actor="pytest")
        item = create_reconciliation(session, pool_id=pool.id, reconciled_on=date(2026, 10, 17),
                                     account_label="测试账户", statement_balance="0.30", actor="pytest", reason="差额")
        item_id = item.id
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE reconciliations DROP CONSTRAINT ck_reconciliations_difference_matches_balances"))
        connection.execute(text("ALTER TABLE reconciliations ALTER COLUMN difference TYPE NUMERIC(18,3)"))
        connection.execute(text("ALTER TABLE reconciliations ADD CONSTRAINT ck_reconciliations_difference_matches_balances CHECK (abs(difference - (statement_balance - system_balance)) <= 0.005)"))
        connection.execute(text("UPDATE reconciliations SET difference = difference + 0.001 WHERE id=:id"), {"id": item_id})
        connection.execute(text("UPDATE alembic_version SET version_num = '0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0
    assert "对账差额与余额不一致" in result.stderr
    with engine.connect() as connection:
        assert str(connection.scalar(text("SELECT difference FROM reconciliations WHERE id=:id"), {"id": item_id})) == "0.301"
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"


def test_active_migration_chain_is_single_current_baseline():
    """活动链为基线、字典编码与分润规则有效期迁移。"""
    result = _alembic({}, "heads")
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.strip() == f"{EXPECTED_HEAD} (head)"

    active_dir = BACKEND_DIR / "alembic" / "squashed_versions"
    active_files = sorted(path.name for path in active_dir.glob("*.py"))
    assert active_files == ["0001_current_schema_baseline.py", "0002_dictionary_codes.py", "0003_profit_rule_periods.py", "0004_profit_rule_codes.py", "0005_deposit_partially_lost.py", "0006_remove_orderedit_config.py", "0007_cashflow_entry_source.py", "0008_consolidated.py", "0009_studio_cashflow_deletion.py"]


def test_custom_column_source_migration_preserves_ambiguous_history(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.lists import ListCustomColumn
    from app.domain.trade_models.form_config import OrderFormField

    engine, _target, env = migration_db
    with Session(engine) as session:
        for key, scopes in (("migration_unique", ("HS",)), ("migration_ambiguous", ("HS", "TH"))):
            for scope in scopes:
                session.add(OrderFormField(order_type_code=scope, field_key=key, label=key,
                    field_type="SELECT", is_custom=True, is_active=(scope != "TH"), options=[], created_by="pytest", updated_by="pytest"))
            session.add(ListCustomColumn(scope="LEDGER", column_key=f"extra:{key}", source_key=key,
                label=key, field_type="SELECT", value_labels={"A": "历史选项"}, created_by="pytest", updated_by="pytest"))
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE list_custom_columns DROP COLUMN source_scope"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT source_key, source_scope, value_labels FROM list_custom_columns WHERE source_key LIKE 'migration_%' ORDER BY source_key")).all()
    assert [(row.source_key, row.source_scope, row.value_labels) for row in rows] == [
        ("migration_ambiguous", None, {"A": "历史选项"}),
        ("migration_unique", None, {"A": "历史选项"}),
    ]


@pytest.mark.parametrize("scope", ["SALEREC", "SALETH", "SALEDG"])
def test_sale_scope_migration_refuses_missing_field_without_changing_config(migration_db, scope):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = '0007'"))
        connection.execute(text("DELETE FROM order_form_fields WHERE order_type_code = :scope AND field_key = 'amount'"), {"scope": scope})
        before = connection.execute(text("SELECT id, order_type_code, field_key, label FROM order_form_fields ORDER BY id")).all()

    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0
    assert scope in result.stderr and "amount" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"
        assert connection.execute(text("SELECT id, order_type_code, field_key, label FROM order_form_fields ORDER BY id")).all() == before


def test_sale_scope_migration_preserves_existing_configuration(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = '0007'"))
        connection.execute(text("UPDATE order_form_fields SET label = '自定义售出金额' WHERE order_type_code = 'SALEREC' AND field_key = 'amount'"))
        before = connection.execute(text("SELECT id, order_type_code, field_key, label, required, is_active, options FROM order_form_fields ORDER BY id")).all()
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD
        assert connection.execute(text("SELECT id, order_type_code, field_key, label, required, is_active, options FROM order_form_fields ORDER BY id")).all() == before


def test_business_dictionary_legacy_keys_migrate_without_overwriting(migration_db):
    engine, _target, env = migration_db
    options = [
        {"value": "text_binv9a_0", "label": "旧自营说明"},
        {"value": "business_mode.self", "label": "新自营说明"},
        {"value": "text_19oxbha_0", "label": "旧下架说明"},
        {"value": "text_19oxbha_0", "label": "后写入的下架说明"},
        {"value": "unknown_future_key", "label": "其他配置"},
    ]
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM option_sets WHERE code='BUSINESS_DICTIONARY_TEXT'"))
        connection.execute(text("INSERT INTO option_sets (code, label, \"group\", editable, options, created_by, updated_by) VALUES ('BUSINESS_DICTIONARY_TEXT', '业务字典说明', 'SYSTEM', false, CAST(:options AS json), 'pytest', 'pytest')"), {"options": json.dumps(options, ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        migrated = connection.scalar(text("SELECT options FROM option_sets WHERE code='BUSINESS_DICTIONARY_TEXT'"))
    assert {item['value']: item['label'] for item in migrated} == {
        "business_mode.self": "新自营说明",
        "account_flow.unlist_platform": "后写入的下架说明",
        "unknown_future_key": "其他配置",
    }


def test_game_channels_upgrade_normalizes_nulls_and_preserves_arrays(migration_db):
    from sqlalchemy.exc import IntegrityError
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE game_type_options ALTER COLUMN channel_regions DROP NOT NULL"))
        connection.execute(text("ALTER TABLE game_type_options DROP CONSTRAINT IF EXISTS ck_game_type_options_channel_regions_array"))
        connection.execute(text("INSERT INTO game_type_options (name, sort_order, is_active, is_default, channel_regions, created_by, updated_by) VALUES ('SQL空值', 0, true, false, NULL, 'pytest', 'pytest'), ('JSON空值', 0, true, false, 'null'::json, 'pytest', 'pytest'), ('已有渠道', 0, true, false, '[{\"value\":\"channel_01\",\"label\":\"一区\"}]'::json, 'pytest', 'pytest')"))
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        rows = dict(connection.execute(text("SELECT name, channel_regions FROM game_type_options WHERE name IN ('SQL空值', 'JSON空值', '已有渠道')")).all())
    assert rows == {"SQL空值": [], "JSON空值": [], "已有渠道": [{"value": "channel_01", "label": "一区"}]}
    with pytest.raises(IntegrityError), engine.begin() as connection:
        connection.execute(text("UPDATE game_type_options SET channel_regions='null'::json WHERE name='SQL空值'"))


def test_game_channels_upgrade_refuses_invalid_data(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM option_sets WHERE code='BUSINESS_DICTIONARY_TEXT'"))
        connection.execute(text("INSERT INTO option_sets (code, label, \"group\", editable, options, created_by, updated_by) VALUES ('BUSINESS_DICTIONARY_TEXT', '业务字典说明', 'SYSTEM', false, '[{\"value\":\"text_binv9a_0\",\"label\":\"原说明\"}]'::json, 'pytest', 'pytest')"))
        connection.execute(text("ALTER TABLE game_type_options DROP CONSTRAINT ck_game_type_options_channel_regions_array"))
        connection.execute(text("INSERT INTO game_type_options (name, sort_order, is_active, is_default, channel_regions, created_by, updated_by) VALUES ('异常渠道', 0, true, false, '{\"legacy\":\"保留\"}'::json, 'pytest', 'pytest')"))
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0 and "非数组数据" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT channel_regions FROM game_type_options WHERE name='异常渠道'")) == {"legacy": "保留"}
        assert connection.scalar(text("SELECT options FROM option_sets WHERE code='BUSINESS_DICTIONARY_TEXT'")) == [{"value": "text_binv9a_0", "label": "原说明"}]
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"


def test_audit_action_labels_upgrade_preserves_unknown_codes(migration_db):
    engine, _target, env = migration_db
    options = [
        {"value": "POOL_CREATE", "label": "旧资金账户名称"},
        {"value": "REBATE_VOID", "label": "旧历史动作名称"},
        {"value": "FUTURE_ACTION", "label": "未知动作", "extra": "保留"},
    ]
    with engine.begin() as connection:
        connection.execute(text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='AUDIT_ACTION'"), {"options": json.dumps(options, ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        migrated = connection.scalar(text("SELECT options FROM option_sets WHERE code='AUDIT_ACTION'"))
    assert migrated == [
        {"value": "POOL_CREATE", "label": "新建资金账户"},
        {"value": "REBATE_VOID", "label": "取消返点"},
        {"value": "FUTURE_ACTION", "label": "未知动作", "extra": "保留"},
    ]


def test_rebate_idempotency_upgrade_preserves_business_time(migration_db):
    from app.finance.rebate.rebate_schemas import RebateOut
    engine, _target, env = migration_db
    response = {"id": 9, "rebate_no": "RB001", "source_order_id": 3, "rebate_type": "SELL", "operator": "pytest", "collected_on": "2026-10-17", "created_at": "2026-10-19T14:30:12", "amount": "100.00"}
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO idempotency_records (user_id, scope, key, payload_hash, response) VALUES (1, 'rebates', 'old-rebate', :hash, CAST(:response AS json))"), {"hash": "a" * 64, "response": json.dumps(response)})
        connection.execute(text("INSERT INTO idempotency_records (user_id, scope, key, payload_hash, response) VALUES (1, 'rebates', 'new-rebate', :hash, CAST(:response AS json))"), {"hash": "b" * 64, "response": json.dumps({**response, "collected_at": "2026-10-17T09:00:00"})})
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        actual = connection.scalar(text("SELECT response FROM idempotency_records WHERE key='old-rebate'"))
        current = connection.scalar(text("SELECT response FROM idempotency_records WHERE key='new-rebate'"))
    assert actual == {**response, "collected_at": "2026-10-17T14:30:12"}
    assert current == {**response, "collected_at": "2026-10-17T09:00:00"}
    assert RebateOut.model_validate(actual).collected_at.isoformat() == "2026-10-17T14:30:12"


def test_rebate_idempotency_upgrade_refuses_invalid_time(migration_db):
    engine, _target, env = migration_db
    response = {"id": 9, "collected_on": "2026-10-17", "created_at": "invalid"}
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO idempotency_records (user_id, scope, key, payload_hash, response) VALUES (1, 'rebates', 'bad-rebate', :hash, CAST(:response AS json))"), {"hash": "c" * 64, "response": json.dumps(response)})
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0 and "缺少有效业务日期或创建时间" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT response FROM idempotency_records WHERE key='bad-rebate'")) == response
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"


def test_form_option_upgrade_preserves_legacy_values_and_labels(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.trade_models.form_config import OrderFormField
    engine, _target, env = migration_db
    with Session(engine) as session:
        field = OrderFormField(order_type_code="HS", field_key="migration_option", label="旧选项", field_type="SELECT",
                               options=["旧值", {"value": "new_01", "label": "新名称"}], is_custom=True,
                               created_by="pytest", updated_by="pytest")
        session.add(field)
        session.commit()
        field_id = field.id
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        options = connection.scalar(text("SELECT options FROM order_form_fields WHERE id=:id"), {"id": field_id})
    assert options == [{"value": "旧值", "label": "旧值"}, {"value": "new_01", "label": "新名称"}]


def test_form_option_upgrade_refuses_ambiguous_duplicate(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.trade_models.form_config import OrderFormField
    engine, _target, env = migration_db
    options = ["旧值", {"value": "旧值", "label": "另一个名称"}]
    with Session(engine) as session:
        field = OrderFormField(order_type_code="HS", field_key="ambiguous_option", label="重复选项", field_type="SELECT",
                               options=options, is_custom=True, created_by="pytest", updated_by="pytest")
        session.add(field)
        session.commit()
        field_id = field.id
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0 and "重复选项" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT options FROM order_form_fields WHERE id=:id"), {"id": field_id}) == options
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"


def test_date_field_upgrade_refuses_historical_time_suffix_without_rewriting(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.parties import Customer
    from app.domain.trade_models.form_config import OrderFormField
    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(OrderFormField(order_type_code="CUSTOMER", field_key="legacy_date", label="日期", field_type="DATE",
                                   is_custom=True, created_by="pytest", updated_by="pytest"))
        session.add(Customer(customer_no="CUS-MIG-DATE", display_name="迁移测试", form_extra={"legacy_date": "2026-10-17T14:30:00"},
                             created_by="pytest", updated_by="pytest"))
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0 and "历史日期字段包含时间后缀" in result.stderr
    with engine.connect() as connection:
        value = connection.scalar(text("SELECT form_extra FROM customers WHERE customer_no='CUS-MIG-DATE'"))
        assert value == {"legacy_date": "2026-10-17T14:30:00"}
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"


def test_multiselect_upgrade_refuses_duplicate_history_without_rewriting(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.parties import Customer
    from app.domain.trade_models.form_config import OrderFormField
    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(OrderFormField(order_type_code="CUSTOMER", field_key="legacy_choices", label="多选", field_type="MULTI_SELECT",
                                   options=[{"value": "A", "label": "甲"}], is_custom=True, created_by="pytest", updated_by="pytest"))
        session.add(Customer(customer_no="CUS-MIG-CHOICE", display_name="迁移测试", form_extra={"legacy_choices": ["A", "A"]},
                             created_by="pytest", updated_by="pytest"))
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0007'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0 and "历史多选字段包含重复值" in result.stderr
    with engine.connect() as connection:
        value = connection.scalar(text("SELECT form_extra FROM customers WHERE customer_no='CUS-MIG-CHOICE'"))
        assert value == {"legacy_choices": ["A", "A"]}
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0007"


def test_delete_pool_fails_closed_when_cashflow_table_is_missing(migration_db):
    from sqlalchemy.exc import ProgrammingError
    from sqlalchemy.orm import Session
    from app.domain.foundation import Pool
    from app.settings.field_definitions.pools import delete_pool

    engine, _target, _env = migration_db
    with Session(engine) as session:
        pool = Pool(code="pool_missing_flow", name="资金账户", created_by="pytest", updated_by="pytest")
        session.add(pool)
        session.commit()
        pool_id = pool.id
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cashflow RENAME TO temporarily_missing_cashflow"))
    with Session(engine) as session:
        with pytest.raises(ProgrammingError):
            delete_pool(session, pool_id, actor="pytest")
        session.rollback()
        assert session.get(Pool, pool_id) is not None


def test_upgrade_0009_keeps_existing_studio_cashflows_active(migration_db):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.domain.foundation import Pool
    from app.finance.cashflow.writes.create import create_cashflow

    engine, _target, env = migration_db
    with Session(engine) as session:
        pool = Pool(code="migration_studio", name="工作室运营")
        session.add(pool)
        session.flush()
        flow = create_cashflow(session, pool_id=pool.id, occurred_on=date(2026, 12, 2),
                               ledger_type="STUDIO", direction="OUT", category="OTHER",
                               amount="1000.00", actor="pytest")
        flow_id = flow.id
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cashflow DROP COLUMN IF EXISTS deleted_at"))
        connection.execute(text("UPDATE alembic_version SET version_num='0008'"))

    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    assert "deleted_at" in _column_names(engine, "cashflow")
    with engine.connect() as connection:
        row = connection.execute(text("SELECT amount, deleted_at FROM cashflow WHERE id=:id"), {"id": flow_id}).one()
        assert str(row.amount) == "1000.00" and row.deleted_at is None

    # 线上已提前标记指定历史流水，正式升级须保留其删除时间。
    with engine.begin() as connection:
        connection.execute(text("UPDATE cashflow SET deleted_at = '2026-12-03 04:00:00' WHERE id=:id"), {"id": flow_id})
        connection.execute(text("UPDATE alembic_version SET version_num='0008'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        deleted_at = connection.scalar(text("SELECT deleted_at FROM cashflow WHERE id=:id"), {"id": flow_id})
        assert deleted_at.isoformat() == "2026-12-03T04:00:00"


def test_upgrade_0007_preserves_unknown_historical_cashflow(migration_db):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.finance.cashflow.writes.create import create_cashflow
    from app.domain.foundation import Pool
    engine, _target, env = migration_db
    with Session(engine) as session:
        pool = Pool(code="migration_pool", name="迁移测试", created_by="pytest", updated_by="pytest")
        session.add(pool)
        session.flush()
        flow = create_cashflow(session, pool_id=pool.id, occurred_on=date(2026, 1, 1),
                               direction="IN", category="OTHER", amount="12", actor="pytest")
        flow_id = flow.id
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cashflow DROP COLUMN entry_source"))
        connection.execute(text("UPDATE alembic_version SET version_num='0006'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        flow = connection.execute(text("SELECT amount, entry_source FROM cashflow WHERE id=:id"), {"id": flow_id}).one()
        assert str(flow.amount) == "12.00" and flow.entry_source is None


def test_upgrade_0006_removes_only_retired_order_edit_configuration(migration_db):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.form_config import OrderFormField
    from app.domain.trade_models.form_config import OrderFormSectionLabel

    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(Order(order_no="HS9988", order_type="HS", trade_date=date(2026, 1, 1),
                          form_extra={"legacy_note": "历史值"},
                          option_label_snapshot={"legacy_note": {"x": "历史名称"}},
                          created_by="pytest", updated_by="pytest"))
        session.add_all([OrderFormField(order_type_code=code, field_key="legacy_note", label="旧字段",
                                      field_type="TEXT", is_custom=True, created_by="pytest", updated_by="pytest")
                         for code in ("ORDEREDIT", "FUNDFLOW", "FUNDREVERSE", "FUNDREPAIR")])
        session.add_all([
            OrderFormSectionLabel(order_type_code=code, section_key="EXTRA", label=label,
                                  created_by="pytest", updated_by="pytest")
            for code, label in [("ORDEREDIT", "旧板块"), ("FUNDFLOW", "旧流水"),
                                ("FUNDREVERSE", "旧冲销"), ("FUNDREPAIR", "旧修复"), ("INVEDIT", "保留板块")]
        ])
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0005'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT COUNT(*) FROM order_form_fields WHERE order_type_code IN ('ORDEREDIT','FUNDFLOW','FUNDREVERSE','FUNDREPAIR')")) == 0
        assert connection.scalar(text("SELECT COUNT(*) FROM order_form_section_labels WHERE order_type_code IN ('ORDEREDIT','FUNDFLOW','FUNDREVERSE','FUNDREPAIR')")) == 0
        assert connection.scalar(text("SELECT label FROM order_form_section_labels WHERE order_type_code='INVEDIT' AND section_key='EXTRA'")) == "保留板块"
        extra, snapshot = connection.execute(text("SELECT form_extra, option_label_snapshot FROM orders WHERE order_no='HS9988'")).one()
        assert extra == {"legacy_note": "历史值"}
        assert snapshot == {"legacy_note": {"x": "历史名称"}}


def test_upgrade_0005_classifies_unsettled_losses_without_changing_amounts(migration_db):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from app.domain.trade_models.deposit_rebate import Deposit
    from app.domain.foundation import Pool
    from app.domain.options import OptionSet

    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(Pool(id=1, code="pool_migration", name="迁移测试账户", created_by="pytest", updated_by="pytest"))
        status_options = session.scalar(select(OptionSet).where(OptionSet.code == "DEPOSIT_STATUS"))
        status_options.options = [{"value": "PAID", "label": "原名称"}]
        session.flush()
        for returned, lost, status in [(0, 20, "PAID"), (30, 20, "PARTIALLY_RETURNED"),
                                       (0, 0, "PAID"), (80, 20, "LOST")]:
            session.add(Deposit(pool_id=1, paid_amount=100, returned_amount=returned, lost_amount=lost,
                                status=status, paid_on=date(2026, 10, 1), created_by="pytest", updated_by="pytest"))
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE deposits DROP CONSTRAINT ck_deposits_deposit_status_valid"))
        connection.execute(text("ALTER TABLE deposits ADD CONSTRAINT ck_deposits_deposit_status_valid CHECK (status IN ('PAID', 'PARTIALLY_RETURNED', 'RETURNED', 'LOST', 'CANCELLED'))"))
        connection.execute(text("UPDATE alembic_version SET version_num='0004'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        rows = connection.execute(text("SELECT status, returned_amount, lost_amount FROM deposits ORDER BY id")).all()
        options = connection.scalar(text("SELECT options FROM option_sets WHERE code='DEPOSIT_STATUS'"))
    assert rows == [("PARTIALLY_LOST", Decimal("0"), Decimal("20")),
                    ("PARTIALLY_LOST", Decimal("30"), Decimal("20")),
                    ("PAID", Decimal("0"), Decimal("0")), ("LOST", Decimal("80"), Decimal("20"))]
    assert options == [{"value": "PAID", "label": "原名称"}, {"value": "PARTIALLY_LOST", "label": "部分损失"}]


def test_upgrade_0003_preserves_existing_company_rates_and_matches_sales(migration_0001_db):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.domain.options import OptionSet
    from app.domain.trade_models.order import Order, OrderEvent

    engine, env = migration_0001_db
    assert _alembic(env, "upgrade", "0002").returncode == 0
    with Session(engine) as session:
        session.add(OptionSet(code="COMPANY_PROFIT_SHARE", label="公司分润", group="BUSINESS", editable=False,
                              options=[{"value": "profit_rate", "label": "35"}, {"value": "loss_rate", "label": "65"}],
                              created_by="pytest", updated_by="pytest"))
        for number, sale_date in (("HS8001", date(2026, 9, 30)), ("HS8002", date(2026, 10, 1))):
            order = Order(order_no=number, order_type="HS", trade_date=sale_date, status="COMPLETED", created_by="pytest", updated_by="pytest")
            session.add(order)
            session.flush()
            session.add(OrderEvent(order_id=order.id, event_no=f"{number}-SELL", event_type="SELL", amount=100,
                                   portion="GROSS", occurred_on=sale_date, is_posted=True, created_by="pytest", updated_by="pytest"))
        session.commit()
    # 模拟真实 0002 库：当时不存在新表和订单字段。
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE orders DROP COLUMN profit_rule_id"))
        connection.execute(text("DROP TABLE profit_allocation_rules"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        rules = connection.execute(text("SELECT rule_type, profit_rate, loss_rate FROM profit_allocation_rules ORDER BY id")).all()
        assert [(row[0], str(row[1]), str(row[2])) for row in rules] == [("profit_allocation_rule_01", "None", "None"), ("profit_allocation_rule_02", "35.00", "65.00")]
        matched = connection.execute(text("SELECT o.order_no, r.rule_type FROM orders o JOIN profit_allocation_rules r ON r.id=o.profit_rule_id ORDER BY o.order_no")).all()
        assert matched == [("HS8001", "profit_allocation_rule_01"), ("HS8002", "profit_allocation_rule_02")]
        assert connection.scalar(text("SELECT count(*) FROM order_events WHERE event_type='SELL'")) == 2


def test_upgrade_0004_converts_legacy_rule_codes_without_changing_orders(migration_db):
    from datetime import date
    from decimal import Decimal
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.profit_rule import ProfitAllocationRule

    engine, _target, env = migration_db
    with Session(engine) as session:
        rule = session.scalar(select(ProfitAllocationRule).where(ProfitAllocationRule.rule_type == "profit_allocation_rule_02"))
        rule.profit_rate, rule.loss_rate = Decimal("35"), Decimal("65")
        session.add(Order(order_no="HS8003", order_type="HS", trade_date=date(2026, 10, 1),
                          status="COMPLETED", profit_rule_id=rule.id, created_by="pytest", updated_by="pytest"))
        session.commit()
        rule_id = rule.id
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE profit_allocation_rules DROP CONSTRAINT ck_profit_allocation_rules_profit_rule_type_valid"))
        connection.execute(text("ALTER TABLE profit_allocation_rules DROP CONSTRAINT ck_profit_allocation_rules_profit_rule_rates_valid"))
        connection.execute(text("UPDATE profit_allocation_rules SET rule_type = CASE rule_type WHEN 'profit_allocation_rule_01' THEN 'RULE1' ELSE 'RULE2' END"))
        connection.execute(text("ALTER TABLE profit_allocation_rules ALTER COLUMN rule_type TYPE VARCHAR(8)"))
        connection.execute(text("ALTER TABLE profit_allocation_rules ADD CONSTRAINT ck_profit_allocation_rules_profit_rule_type_valid CHECK (rule_type IN ('RULE1', 'RULE2'))"))
        connection.execute(text("ALTER TABLE profit_allocation_rules ADD CONSTRAINT ck_profit_allocation_rules_profit_rule_rates_valid CHECK ((rule_type = 'RULE1' AND profit_rate IS NULL AND loss_rate IS NULL) OR (rule_type = 'RULE2' AND profit_rate IS NOT NULL AND loss_rate IS NOT NULL AND profit_rate BETWEEN 0 AND 100 AND loss_rate BETWEEN 0 AND 100))"))
        connection.execute(text("UPDATE alembic_version SET version_num='0003'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        row = connection.execute(text("SELECT rule_type, profit_rate, loss_rate FROM profit_allocation_rules WHERE id=:id"), {"id": rule_id}).one()
        assert row == ("profit_allocation_rule_02", Decimal("35.00"), Decimal("65.00"))
        assert connection.scalar(text("SELECT profit_rule_id FROM orders WHERE order_no='HS8003'")) == rule_id
        assert connection.scalar(text("SELECT rule_type FROM profit_allocation_rules WHERE id=1")) == "profit_allocation_rule_01"


def test_upgrade_0002_migrates_existing_data_without_changing_financial_links(migration_0001_db):
    from collections import defaultdict
    from datetime import date
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from app.business.inventory.account_create import create_account
    from app.business.orders.creation.create import create_order
    from app.domain.foundation import GameTypeOption, Pool
    from app.domain.options import OptionSet
    from app.domain.trade_models.order import OrderEvent
    from app.domain.users import User
    from app.finance.cashflow.writes.create import create_cashflow
    from scripts.test_example_seed import seed_example_catalog, seed_example_data

    engine, env = migration_0001_db
    with Session(engine) as session:
        seed_example_data(session, actor="pytest", stats=defaultdict(int))
        seed_example_catalog(session)
        operator = User(username="migration-test", display_name="测试员工", password_hash="test",
                        role="OPERATOR", owner_scope="ALL", is_active=True)
        session.add(operator)
        session.flush()
        game = session.scalar(select(GameTypeOption).where(GameTypeOption.name == "王者荣耀"))
        platform = session.scalar(select(OptionSet).where(OptionSet.code == "INTERMEDIARY_PLATFORM"))
        platform.options = [{"value": "千寻", "label": "千寻"}, {"value": "盼之", "label": "盼之"},
                            {"value": "螃蟹", "label": "螃蟹"}]
        account = create_account(session, game_account="legacy-migration-test", game_type=game.name,
                                 channel_region="安卓QQ", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        account.wallet_realname = "未注销"
        order = create_order(session, order_type="HS", trade_date=date(2026, 1, 1), actor="pytest", account_id=account.id,
                             form_extra={"business_responsible_ids": [operator.id]})
        order.account_snapshot = {"game_type": "王者荣耀", "channel_region": "安卓QQ", "wallet_realname": "未注销"}
        session.add(OrderEvent(order_id=order.id, event_no="MIGRATION-LIST", event_type="OPERATE", amount=0,
                               occurred_on=date(2026, 1, 1), is_posted=True, created_by="pytest", updated_by="pytest",
                               form_extra={"operation_type": "CONSIGNMENT", "consignment_platforms": ["盼之"]}))
        pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
        flow = create_cashflow(session, pool_id=pool.id, occurred_on=date(2026, 1, 1), direction="IN",
                               category="OTHER", amount="123.45", actor="pytest")
        pool.code = "HJ_INVEST"
        game.channel_regions = ["安卓QQ"]
        session.flush()
        account_id, order_id, flow_id, pool_id = account.id, order.id, flow.id, pool.id
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE orders DROP COLUMN option_label_snapshot"))
        connection.execute(text("ALTER TABLE attachments ALTER COLUMN attachment_no SET NOT NULL"))

    first = _alembic(env, "upgrade", "head")
    assert first.returncode == 0, first.stdout + first.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD
        assert next(column for column in inspect(connection).get_columns("attachments") if column["name"] == "attachment_no")["nullable"] is True
        stock = connection.execute(text("SELECT game_type, channel_region, wallet_realname FROM stocks WHERE id=:id"), {"id": account_id}).one()
        assert tuple(stock) == ("game_01", "channel_01", "N")
        snapshot = connection.scalar(text("SELECT account_snapshot FROM orders WHERE id=:id"), {"id": order_id})
        assert snapshot["game_type_label"] == "王者荣耀" and snapshot["channel_region_label"] == "安卓QQ"
        event = connection.scalar(text("SELECT form_extra FROM order_events WHERE event_no='MIGRATION-LIST'"))
        assert event["consignment_platforms"] == ["intermediary_platform_02"]
        assert event["consignment_platform_labels"] == {"intermediary_platform_02": "盼之"}
        flow = connection.execute(text("SELECT pool_id, amount FROM cashflow WHERE id=:id"), {"id": flow_id}).one()
        assert flow.pool_id == pool_id and str(flow.amount) == "123.45"
        assert connection.scalar(text("SELECT code FROM pools WHERE id=:id"), {"id": pool_id}) == "pool_03"
        assert connection.scalar(text("SELECT COUNT(*) FROM audit_logs WHERE entity_type='dictionary_migration' AND entity_id='0002'")) == 1
    again = _alembic(env, "upgrade", "head")
    assert again.returncode == 0, again.stdout + again.stderr


def test_upgrade_0002_keeps_custom_option_names_in_detail_and_export(migration_0001_db):
    import csv
    import io
    from datetime import date
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from app.business.shared.order_detail.view.extras import build_detail_extras
    from app.business.shared.order_detail.view.execution_schemas import AccountExecutionOrderOut
    from app.domain.lists import ListCustomColumn
    from app.domain.trade_models.order import Order
    from app.domain.trade_models.form_config import OrderFormField
    from app.settings.lists.export import build_list_csv

    engine, env = migration_0001_db
    with Session(engine) as session:
        session.add(OrderFormField(order_type_code="HS", field_key="legacy_quality_tag", label="历史质量",
                                   field_type="SELECT", options=[{"value": "旧代码", "label": "原质量"}],
                                   is_custom=True, section="PARTICIPANT"))
        session.add(OrderFormField(order_type_code="HS", field_key="legacy_feature_tags", label="历史标签",
                                   field_type="MULTI_SELECT", options=[{"value": "旧甲", "label": "原甲"},
                                                                       {"value": "旧乙", "label": "原乙"}],
                                   is_custom=True, section="PARTICIPANT"))
        session.add(ListCustomColumn(scope="LEDGER", column_key="extra:legacy_quality_tag", label="历史质量",
                                     source_key="legacy_quality_tag", field_type="SELECT",
                                     value_labels={"旧代码": "原质量", "已删代码": "已删原名称",
                                                   "legacy_quality_tag_03": "已删编码名称"}))
        session.add(ListCustomColumn(scope="LEDGER", column_key="extra:legacy_feature_tags", label="历史标签",
                                     source_key="legacy_feature_tags", field_type="MULTI_SELECT",
                                     value_labels={"旧甲": "原甲", "旧乙": "原乙"}))
        session.add(Order(order_no="HS9981", order_type="HS", trade_date=date(2026, 1, 1),
                          form_extra={"legacy_quality_tag": "旧代码", "legacy_feature_tags": ["旧甲", "旧乙"]}))
        session.add(Order(order_no="HS9983", order_type="HS", trade_date=date(2026, 1, 1),
                          form_extra={"legacy_quality_tag": "已删代码"}))
        session.add(Order(order_no="HS9984", order_type="HS", trade_date=date(2026, 1, 1),
                          form_extra={"legacy_quality_tag": "legacy_quality_tag_03"}))
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE orders DROP COLUMN option_label_snapshot"))

    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with Session(engine) as session:
        order = session.scalar(select(Order).where(Order.order_no == "HS9981"))
        column = session.scalar(select(ListCustomColumn).where(ListCustomColumn.source_key == "legacy_quality_tag"))
        assert order.form_extra["legacy_quality_tag"] == "legacy_quality_tag_01"
        assert column.value_labels == {"legacy_quality_tag_01": "原质量", "legacy_quality_tag_02": "已删原名称",
                                       "legacy_quality_tag_03": "已删编码名称"}
        exported, _ = build_list_csv(session, "LEDGER", [{"order_no": order.order_no, "form_extra": order.form_extra,
                                                            "option_label_snapshot": order.option_label_snapshot}])
        exported_row = next(csv.DictReader(io.StringIO(exported.lstrip("\ufeff"))))
        assert exported_row["历史质量"] == "原质量"
        assert json.loads(exported_row["历史标签"]) == ["原甲", "原乙"]
        view = AccountExecutionOrderOut(
            order_id=order.id, order_no=order.order_no, order_type=order.order_type,
            trade_date=order.trade_date, created_at=order.created_at, status=order.status,
            operator="-", events=[], option_label_snapshot=order.option_label_snapshot,
            extra_values=order.form_extra,
        )
        fields = {item.field_key: item for item in session.scalars(select(OrderFormField).where(
            OrderFormField.order_type_code == "HS",
            OrderFormField.field_key.in_(["legacy_quality_tag", "legacy_feature_tags"]),
        )).all()}
        extras = build_detail_extras([view], {"HS": fields})
        assert extras[0].value == "原质量"
        assert extras[1].value == "原甲、原乙"
        deleted_order = session.scalar(select(Order).where(Order.order_no == "HS9983"))
        assert deleted_order.form_extra["legacy_quality_tag"] == "legacy_quality_tag_02"
        assert deleted_order.option_label_snapshot["legacy_quality_tag"] == "已删原名称"
        from app.business.shared.form_config.form_field_admin_ops.writes import update_order_form_field
        field = session.scalar(select(OrderFormField).where(OrderFormField.field_key == "legacy_quality_tag"))
        update_order_form_field(session, field.id, actor="pytest", options=[
            {"value": "legacy_quality_tag_01", "label": "原质量"}, {"label": "新选项"},
        ])
        assert field.options[-1]["value"] == "legacy_quality_tag_04"


def test_upgrade_0002_finance_import_requires_current_pool_code(migration_0001_db):
    from datetime import date
    from sqlalchemy import select
    from sqlalchemy.orm import Session
    from app.business.orders.importing.cashflows import import_cashflows
    from app.business.orders.importing.parser import ImportRow, ImportTable
    from app.core.errors import Validation
    from app.core.security import CurrentUser, ROLE_ADMIN
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order

    engine, env = migration_0001_db
    with Session(engine) as session:
        pool = Pool(code="OLD_POOL", name="原资金账户")
        session.add_all([pool, Order(order_no="HS9982", order_type="HS", trade_date=date(2026, 1, 1))])
        session.flush()
        pool_id = pool.id
        session.commit()
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr

    headers = ("订单号", "流水号", "业务类别编码", "方向", "金额", "时间", "资金账户编码", "核算属性", "来源类型")
    values = ("HS9982", "SR09982", "OTHER", "收入", "12.50", "2026-01-01", "OLD_POOL", "OTHER_INCOME", "MANUAL")
    tables = {"cashflows": ImportTable(headers, (ImportRow("资金明细", 2, values),))}
    user = CurrentUser.build(id=1, username="pytest", roles=[ROLE_ADMIN], owner_scope="ALL")
    with Session(engine) as session:
        assert session.get(Pool, pool_id).code == "pool_01"
        with pytest.raises(Validation, match="资金账户不存在或无权使用"):
            import_cashflows(session, tables, [], {"HS9982": "update"}, user)
        values = (*values[:6], "pool_01", *values[7:])
        tables = {"cashflows": ImportTable(headers, (ImportRow("资金明细", 2, values),))}
        assert import_cashflows(session, tables, [], {"HS9982": "update"}, user)[0] == 1
        flow = session.scalar(select(Cashflow).where(Cashflow.flow_no == "SR09982"))
        assert flow.pool_id == pool_id and str(flow.amount) == "12.50"
        assert import_cashflows(session, tables, [], {"HS9982": "update"}, user)[1] == 1
        assert len(session.scalars(select(Cashflow).where(Cashflow.flow_no == "SR09982")).all()) == 1


def test_upgrade_0002_recognizes_previously_migrated_local_data(migration_0001_db):
    from sqlalchemy.orm import Session
    from app.domain.options import OptionSet

    engine, env = migration_0001_db
    with Session(engine) as session:
        session.add_all([OptionSet(code=code, label="已执行", group="SYSTEM", editable=False, options=[],
                                   created_by="pytest", updated_by="pytest") for code in
                         ("DICTIONARY_CODE_MIGRATION_V1", "CONSIGNMENT_CODE_MIGRATION_V1")])
        session.commit()
    with engine.connect() as connection:
        before = connection.scalar(text("SELECT COUNT(*) FROM audit_logs"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD
        assert connection.scalar(text("SELECT COUNT(*) FROM audit_logs")) == before
        assert connection.scalar(text("SELECT COUNT(*) FROM option_sets WHERE code IN ('DICTIONARY_CODE_MIGRATION_V1', 'CONSIGNMENT_CODE_MIGRATION_V1')")) == 0


def test_upgrade_0002_rolls_back_when_legacy_reference_is_invalid(migration_0001_db):
    from sqlalchemy.orm import Session
    from app.business.inventory.account_create import create_account

    engine, env = migration_0001_db
    with Session(engine) as session:
        account = create_account(session, game_account="unmapped-migration-test", game_type="不存在的游戏",
                                 business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
        session.commit()
        account_id = account.id
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE orders DROP COLUMN option_label_snapshot"))
        connection.execute(text("ALTER TABLE attachments ALTER COLUMN attachment_no SET NOT NULL"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0001"
        assert connection.scalar(text("SELECT game_type FROM stocks WHERE id=:id"), {"id": account_id}) == "不存在的游戏"
        assert "option_label_snapshot" not in _column_names(engine, "orders")
        assert next(column for column in inspect(connection).get_columns("attachments") if column["name"] == "attachment_no")["nullable"] is False


def test_downgrade_and_upgrade_roundtrip(migration_db, migration_0001_db):
    engine, target, env = migration_db
    blocked = _alembic(env, "downgrade", "0001")
    assert blocked.returncode != 0 and "不能自动降级" in blocked.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD

    baseline_engine, baseline_env = migration_0001_db
    assert _alembic(baseline_env, "downgrade", "base").returncode == 0

    with baseline_engine.connect() as connection:
        remaining = set(inspect(connection).get_table_names())
        assert remaining == {"alembic_version"}

    upgraded = _alembic(baseline_env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr


def test_orders_status_check_dropped_draft(migration_db):
    """当前基线产出的 orders CHECK 必须与订单状态枚举一致且不含 DRAFT。

    双向断言的原因：`alembic check` 不校验 CHECK 内容，删/加枚举值若漏了迁移它照样报绿。
    ① 当前 OrderStatus 全部可写入 → 防止以后加枚举值却忘了重建表；
    ② 'DRAFT' 必须被 CHECK 拒绝 → 防止旧状态重新进入基线。
    跨方言用约束定义文本断言（PG 将 IN 渲染为 = ANY(ARRAY[...])，故只校验成员与排除项）。
    """
    from app.domain.enums import OrderStatus

    engine, _target, _env = migration_db
    clause = _check_clauses(engine, "orders")
    for status in OrderStatus:
        assert f"'{status.value}'" in clause, f"orders CHECK 缺少 {status.value}：{clause}"
    assert "DRAFT" not in clause, f"orders CHECK 不应含 DRAFT：{clause}"


def test_order_event_portion_check_matches_domain_enum(migration_db):
    """事件份额必须与 Portion 枚举一致，非法份额不能进入核算表。"""
    from app.domain.enums import Portion

    engine, _target, _env = migration_db
    clause = _check_clauses(engine, "order_events")
    for value in Portion.values():
        assert f"'{value}'" in clause, f"order_events CHECK 缺少 {value}：{clause}"


def test_accounts_status_check_drops_legacy_pending(migration_db):
    """账号周期不再保留 INSTALLMENT，分期阶段由订单/分期状态承载。"""
    engine, _target, _env = migration_db
    clause = _check_clauses(engine, "stocks")
    assert "'PENDING'" not in clause
    for value in ("WAITING", "SOLD", "VOID"):
        assert f"'{value}'" in clause, f"stocks CHECK 应含 {value}：{clause}"


def test_retired_product_checks_are_removed(migration_db):
    """下线代分期后，数据库约束不得继续接受历史枚举值。"""
    engine, _target, _env = migration_db
    orders_clause = _check_clauses(engine, "orders")
    type_defs_clause = _check_clauses(engine, "order_type_defs")
    installments_clause = _check_clauses(engine, "installments")
    cashflow_clause = _check_clauses(engine, "cashflow")

    assert "'CREDIT'" not in orders_clause
    assert "'CREDIT'" not in type_defs_clause
    assert "'ADVANCE_PURCHASE'" not in installments_clause
    assert "'DFQ_PRINCIPAL'" not in cashflow_clause


def test_account_status_constraint_keeps_inventory_status_independent(migration_db):
    """账号状态 CHECK 含 WAITING 而不含 IN_STOCK，库存状态保留独立列。"""
    engine, _target, _env = migration_db
    cols = _column_names(engine, "stocks")
    assert "inventory_status" in cols, "库存状态应独立保留为列"
    checks = inspect(engine).get_check_constraints("stocks")
    # 只取 status 约束（排除 inventory_status 那条，后者合法含 IN_STOCK）。
    status_clause = next(
        c["sqltext"]
        for c in checks
        if "inventory_status" not in c["sqltext"]
        and all(v in c["sqltext"] for v in ("WAITING", "SOLD", "VOID"))
    )
    assert "WAITING" in status_clause, "status 应已更名为 WAITING"
    assert "IN_STOCK" not in status_clause, "旧 IN_STOCK 应从 status CHECK 移除"


def test_installment_status_options_hide_internal_pending(migration_db):
    """PENDING 仅保留内部流程使用，不进入分期业务状态词典。"""
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        raw = connection.execute(
            text("SELECT options FROM option_sets WHERE code = 'INSTALLMENT_STATUS'")
        ).scalar_one()
        values = raw if isinstance(raw, list) else json.loads(raw)
        assert [item["value"] for item in values] == [
            "ACTIVE", "OVERDUE", "SETTLED", "DELIVERED", "DEFAULTED", "CLOSED", "CANCELLED"
        ]
        assert values[0]["label"] == "还款中"


def test_production_drill_validates_migration_field_changes():
    """生产副本须在迁移前后采样并验证字段变更，再报告结构演练通过。"""
    script = (BACKEND_DIR.parent / "scripts/ops/production_drill_remote.sh").read_text(encoding="utf-8")
    before = script.index("before_revision, before_rows = migration_field_snapshot(engine)")
    migration = script.index("subprocess.run(['alembic', 'upgrade', 'head']")
    after = script.index("after_revision, after_rows = migration_field_snapshot(engine)")
    verification = script.index("verify_migration_fields(before_revision, after_revision, before_rows, after_rows, cfg)")
    schema_check = script.index("subprocess.run(['python3', '/candidate/deploy/scripts/schema_diff.py'")
    assert before < migration < after < verification < schema_check


def test_release_guard_detects_retired_scope_field_and_section_changes(migration_db):
    """已核查配置的字段及板块变化必须改变摘要；其他表单不会影响摘要。"""
    from sqlalchemy.orm import Session
    from app.domain.trade_models.form_config import OrderFormField, OrderFormSectionLabel
    from scripts.release_form_config_guard import form_config_digest, verify_form_config

    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(OrderFormField(order_type_code="ORDEREDIT", field_key="legacy_note", label="旧字段"))
        session.add(OrderFormField(order_type_code="FUNDFLOW", field_key="legacy_note", label="旧流水字段"))
        session.add(OrderFormSectionLabel(order_type_code="FUNDFLOW", section_key="EXTRA", label="旧板块"))
        session.commit()
    original = form_config_digest(engine)
    assert len(original) == 64
    verify_form_config(engine, original)
    result = subprocess.run([sys.executable, "scripts/release_form_config_guard.py", original],
                            cwd=BACKEND_DIR, env={**os.environ, **env}, capture_output=True, text=True)
    assert result.returncode == 0, result.stderr
    with engine.begin() as connection:
        connection.execute(text("UPDATE order_form_fields SET label='新字段' WHERE order_type_code='ORDEREDIT'"))
    with pytest.raises(ValueError, match="配置"):
        verify_form_config(engine, original)
    changed_field = form_config_digest(engine)
    with engine.begin() as connection:
        connection.execute(text("UPDATE order_form_section_labels SET label='新板块' WHERE order_type_code='FUNDFLOW'"))
    assert form_config_digest(engine) != changed_field
    current = form_config_digest(engine)
    with engine.begin() as connection:
        connection.execute(text("UPDATE order_form_fields SET label=label || '变更' WHERE order_type_code='HS'"))
    assert form_config_digest(engine) == current
    with pytest.raises(ValueError, match="摘要"):
        verify_form_config(engine, "invalid")
    from datetime import date
    from app.domain.trade_models.order import Order
    from app.domain.foundation import Pool
    from app.finance.cashflow.writes.create import create_cashflow
    with Session(engine) as session:
        session.add(Order(order_no="HS9987", order_type="HS", trade_date=date(2026, 1, 1),
                          form_extra={"legacy_note": "历史值"}, created_by="pytest", updated_by="pytest"))
        session.commit()
    with pytest.raises(ValueError, match="配置"):
        verify_form_config(engine, current)
    with engine.begin() as connection:
        connection.execute(text("UPDATE orders SET form_extra='{}' WHERE order_no='HS9987'"))
    assert form_config_digest(engine) == current
    with Session(engine) as session:
        pool = Pool(code="guard_pool", name="测试账户", created_by="pytest", updated_by="pytest")
        session.add(pool)
        session.flush()
        flow = create_cashflow(session, pool_id=pool.id, occurred_on=date(2026, 1, 1),
                               direction="IN", category="OTHER", amount="12", actor="pytest")
        flow.form_extra = {"legacy_note": "历史值"}
        session.commit()
    with pytest.raises(ValueError, match="配置"):
        verify_form_config(engine, current)


def test_removed_business_type_creation_fields_migration_preserves_other_configuration(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.trade_models.form_config import OrderFormField

    engine, _target, env = migration_db
    with Session(engine) as session:
        for key in ("code", "sequence_prefix"):
            existing = session.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSORDER", OrderFormField.field_key == key))
            if existing is None:
                session.add(OrderFormField(order_type_code="SYSORDER", field_key=key, label=key, field_type="TEXT", created_by="pytest", updated_by="pytest"))
        name = session.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSORDER", OrderFormField.field_key == "name"))
        name.label = "保留设置"
        session.add(OrderFormField(order_type_code="SYSGAME", field_key="sequence_prefix", label="保留其他表单", field_type="TEXT", is_custom=True, created_by="pytest", updated_by="pytest"))
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = '0007'"))
        before = connection.execute(text("SELECT id, order_type_code, field_key FROM order_form_fields")).all()
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    from alembic.config import Config
    from scripts.release_form_field_impact import verify_migration_fields
    with engine.connect() as connection:
        after = connection.execute(text("SELECT id, order_type_code, field_key FROM order_form_fields")).all()
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    verify_migration_fields("0007", "0008", [tuple(row) for row in before], [tuple(row) for row in after], cfg)
    with Session(engine) as session:
        fields = session.scalars(select(OrderFormField).where(OrderFormField.order_type_code == "SYSORDER")).all()
        assert {field.field_key for field in fields} == {"name", "is_zero_principal", "sort_order", "description"}
        assert next(field for field in fields if field.field_key == "name").label == "保留设置"
        assert session.scalar(select(OrderFormField).where(OrderFormField.order_type_code == "SYSGAME", OrderFormField.field_key == "sequence_prefix")).label == "保留其他表单"
        assert session.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD
