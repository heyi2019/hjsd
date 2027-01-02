"""MIGRATE-01 T01 / SYS-01-01：单一基线迁移 — 可重复执行、不覆盖旧库、Up/Down 闭环。

SQLite 已于 2026-11 整体下线，本文件全部迁移测试改为在 **PostgreSQL** 上验证：
每次用例向同一 PG 实例申请一个独立的临时库（probe），跑 `alembic upgrade head`，
用 PG 内省断言 schema / 种子数据，teardown 时 `DROP DATABASE ... WITH (FORCE)` 归还。
不触碰 dev / test / release / 生产任何既有库。
"""
from __future__ import annotations

from migration_support import BACKEND_DIR, _alembic, _check_clauses, _column_names, _unique_index_names

import json
import os
import subprocess
import sys

import pytest
from sqlalchemy import inspect, text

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


EXPECTED_HEAD = "0025"


def test_wechat_option_snapshot_matches_actual_migration(migration_db):
    engine, _target, env = migration_db
    query = text('select coalesce(json_agg(json_build_array(id, code, label, "group", editable, options, description) order by code), \'[]\'::json) from option_sets')
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM option_sets WHERE code='WECHAT_FOLLOWUP_STATUS'"))
        connection.execute(text("UPDATE alembic_version SET version_num='0013'"))
        before = connection.scalar(query)
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        after = connection.scalar(query)
    result = subprocess.run(
        [sys.executable, 'scripts/release_form_field_impact.py', '--option-sets'],
        input=json.dumps({'before_revision': '0013', 'after_revision': '0014', 'before': before, 'after': after}),
        text=True, capture_output=True, cwd=BACKEND_DIR, env=env,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == '1'


def test_wechat_migration_removes_legacy_raw_attachment_table(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text('DROP TABLE IF EXISTS wechat_attachments'))
        connection.execute(text('CREATE TABLE wechat_attachments (id integer PRIMARY KEY, data bytea NOT NULL)'))
        connection.execute(text("INSERT INTO wechat_attachments (id, data) VALUES (1, decode('616263', 'hex'))"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode == 0, result.stderr
    assert 'wechat_attachments' not in inspect(engine).get_table_names()
    assert 'wechat_messages' in inspect(engine).get_table_names()
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM audit_logs WHERE action = 'WECHAT_ATTACHMENT_PURGE'")) == 1


def test_merged_0013_preserves_profit_override_configuration(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE order_form_fields SET override_allowed = false WHERE order_type_code = 'ALLOCATION' AND field_key = 'business_responsible_ids'"))
        connection.execute(text("UPDATE order_form_fields SET required = false WHERE order_type_code = 'INSTCANCEL' AND field_key = 'refund_amount'"))
        connection.execute(text("UPDATE order_form_fields SET required = false WHERE order_type_code = 'HS' AND field_key = 'customer_id'"))
        connection.execute(text("DELETE FROM order_form_fields WHERE order_type_code = 'DG' AND field_key = 'customer_id'"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0012'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert connection.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == EXPECTED_HEAD
        assert "pending_installment_cancellations" not in inspect(engine).get_table_names()
        assert connection.execute(text("SELECT required FROM order_form_fields WHERE order_type_code = 'INSTCANCEL' AND field_key = 'refund_amount'")).scalar_one() is False
        assert connection.execute(text("SELECT required FROM order_form_fields WHERE order_type_code = 'HS' AND field_key = 'customer_id'")).scalar_one() is False
        assert connection.execute(text("SELECT required FROM order_form_fields WHERE order_type_code = 'DG' AND field_key = 'customer_id'")).scalar_one() is True
        assert connection.execute(text("SELECT override_allowed FROM order_form_fields WHERE order_type_code = 'ALLOCATION' AND field_key = 'business_responsible_ids'")).scalar_one() is False


def test_merged_0013_adds_profit_override_column_to_old_database(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM order_form_fields WHERE order_type_code = 'ALLOCATION' AND field_key IN ('business_responsible_ids', 'sell_responsible_ids', 'operation_responsible_ids')"))
        connection.execute(text("ALTER TABLE order_form_fields DROP COLUMN override_allowed"))
        connection.execute(text("ALTER TABLE customer_leads DROP COLUMN pending_conversion"))
        for column in ("customer_id", "request_type", "target"):
            connection.execute(text(f"ALTER TABLE customer_leads ALTER COLUMN {column} SET NOT NULL"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0012'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert "pending_installment_payments" not in inspect(engine).get_table_names()
        assert "pending_conversion" in _column_names(engine, "customer_leads")
        columns = {column["name"]: column for column in inspect(engine).get_columns("customer_leads")}
        assert all(columns[name]["nullable"] for name in ("customer_id", "request_type", "target"))
        rows = dict(connection.execute(text("SELECT field_key, override_allowed FROM order_form_fields WHERE order_type_code = 'ALLOCATION' AND field_key IN ('business_responsible_ids', 'sell_responsible_ids', 'operation_responsible_ids')")).all())
        assert rows == {"business_responsible_ids": False, "sell_responsible_ids": True, "operation_responsible_ids": False}


def test_migration_template_names_are_unique_across_sessions():
    env = {**os.environ, "PYTEST_XDIST_WORKER": "gw0", "PYTHONPATH": os.pathsep.join(sys.path)}
    command = [sys.executable, "-c", "from migration_support import _template_db_name; print(_template_db_name())"]
    names = [subprocess.check_output(command, env=env, cwd=os.path.dirname(__file__), text=True).strip() for _ in range(2)]
    assert names[0] != names[1]
    assert all(len(name) <= 63 for name in names)


@pytest.mark.parametrize("existing", [False, True])
def test_income_options_upgrade_preserves_existing_configuration(migration_db, existing):
    from app.shared.options.option_codes import option_sequence_key
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("DELETE FROM option_sets WHERE code = 'STUDIO_INCOME_ITEM'"))
        if existing:
            connection.execute(text("""
                INSERT INTO option_sets (code, label, "group", editable, options, created_by, updated_by)
                VALUES ('STUDIO_INCOME_ITEM', '收入科目', 'FUND', true,
                        '[{"value":"custom_01","label":"自定义"}]'::json, 'test', 'test')
            """))
        connection.execute(text("UPDATE alembic_version SET version_num = '0011'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        options = connection.execute(text("SELECT options FROM option_sets WHERE code = 'STUDIO_INCOME_ITEM'")).scalar_one()
        sequence = connection.execute(text("SELECT current_value FROM document_sequences WHERE sequence_key = :key"),
                                      {"key": option_sequence_key("option-set:STUDIO_INCOME_ITEM")}).scalar_one()
    assert options == ([{"value": "custom_01", "label": "自定义"}] if existing else [
        {"value": "studio_income_item_01", "label": "货款"}, {"value": "studio_income_item_02", "label": "其他"},
    ])
    assert sequence == (0 if existing else 2)


def test_income_sequence_upgrade_covers_archived_codes_without_decreasing(migration_db):
    from app.shared.options.option_codes import option_sequence_key
    engine, _target, env = migration_db
    key = option_sequence_key("option-set:STUDIO_INCOME_ITEM")
    with engine.begin() as connection:
        connection.execute(text("UPDATE document_sequences SET current_value = 17 WHERE sequence_key = :key"), {"key": key})
        connection.execute(text("""
            INSERT INTO option_sets (code, label, "group", editable, options, created_by, updated_by)
            VALUES ('OPTION_ITEM_ARCHIVE', '历史字典选项', 'SYSTEM', false,
                    '[{"value":"STUDIO_INCOME_ITEM:studio_income_item_21","label":"旧科目"}]'::json, 'test', 'test')
            ON CONFLICT (team_id, code) DO UPDATE SET options = EXCLUDED.options
        """))
        connection.execute(text("UPDATE alembic_version SET version_num = '0011'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert connection.execute(text("SELECT current_value FROM document_sequences WHERE sequence_key = :key"), {"key": key}).scalar_one() == 21


def test_counterparty_type_upgrade_preserves_existing_options(migration_db):
    from app.shared.options.option_codes import option_sequence_key
    engine, _target, env = migration_db
    with engine.begin() as connection:
        options = connection.execute(text("SELECT options FROM option_sets WHERE code = 'COUNTERPARTY_TYPE'")).scalar_one()
        connection.execute(text("UPDATE option_sets SET editable = false WHERE code = 'COUNTERPARTY_TYPE'"))
        connection.execute(text("ALTER TABLE counterparties ALTER COLUMN type TYPE varchar(16)"))
        connection.execute(text("ALTER TABLE counterparties ADD CONSTRAINT ck_counterparties_counterparty_type_valid CHECK (type IN ('PEER', 'SUPPLIER', 'PLATFORM'))"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0011'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        row = connection.execute(text("SELECT editable, options FROM option_sets WHERE code = 'COUNTERPARTY_TYPE'")).one()
        assert row.editable and row.options == options
        assert connection.execute(text("SELECT current_value FROM document_sequences WHERE sequence_key = :key"),
                                  {"key": option_sequence_key("option-set:COUNTERPARTY_TYPE")}).scalar_one() == 0
    column = next(item for item in inspect(engine).get_columns("counterparties") if item["name"] == "type")
    assert column["type"].length == 64
    assert not any("counterparty_type_valid" in (item["name"] or "") for item in inspect(engine).get_check_constraints("counterparties"))


@pytest.mark.parametrize("code", ["LEAD_TYPE", "CUSTOMER_SOURCE", "SUPPLIER_SOURCE",
                                  "INTERMEDIARY_PLATFORM", "INTERMEDIARY_TYPE", "COMPENSATION_TYPE", "STUDIO_EXPENSE_ITEM"])
def test_editable_dictionary_sequence_exists_before_first_custom_item(migration_db, code):
    from app.shared.options.option_codes import option_sequence_key
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        current = connection.execute(text("SELECT current_value FROM document_sequences WHERE sequence_key = :key"),
                                     {"key": option_sequence_key(f"option-set:{code}")}).scalar_one()
    assert current == 0

EXPECTED_TABLES = {
    "pools",
    "order_type_defs",
    "document_sequences",
    "audit_logs",
    "idempotency_records",
    "alembic_version",
}


def test_migration_target_must_be_postgres():
    """迁移目标必须是 PostgreSQL（SQLite 已整体下线）。"""
    from app.core.settings import get_settings

    assert get_settings().alembic_url.startswith("postgresql"), (
        "alembic_url 必须指向 PostgreSQL，SQLite 已不支持"
    )


def _assert_unique_indexes_only(engine):
    schema = inspect(engine)
    for table, redundant, keep, keys in (
        ("weibo_settings", "ix_weibo_settings_team_id", "uq_weibo_settings_team_user", ["team_id", "user_id"]),
        ("weibo_state_revisions", "ix_weibo_state_revisions_team_id", "uq_weibo_revisions_team_user", ["team_id", "user_id"]),
        ("orders", "ix_orders_account_id", "uq_orders_account_id", ["account_id"]),
        ("wechat_batch_analysis_items", "ix_wechat_batch_analysis_items_batch_id",
         "uq_wechat_batch_conversation", ["batch_id", "conversation_id"]),
        ("wechat_conversation_customers", "ix_wechat_conversation_customers_conversation_id",
         "uq_wechat_conversation_customer", ["conversation_id", "customer_id"]),
        ("balance_snapshots", "ix_balance_snapshots_pool_date", "uq_balance_snapshots_scope", ["pool_id", "snapshot_on"]),
    ):
        assert redundant not in {idx["name"] for idx in schema.get_indexes(table)}
        assert any(u["name"] == keep and u["column_names"] == keys for u in schema.get_unique_constraints(table))


def test_upgrade_creates_v1_schema_and_seeds(migration_db):
    engine, _target, _env = migration_db
    _assert_unique_indexes_only(engine)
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
        for code in ("INTERMEDIARY_PLATFORM", "CUSTOMER_SOURCE", "SUPPLIER_SOURCE", "STUDIO_EXPENSE_ITEM",
                     "INTERMEDIARY_TYPE", "COMPENSATION_TYPE"):
            assert option_sets[code] == [], code
        assert option_sets.keys().isdisjoint({"STUDIO_EXPENSE_POOL", "REFUND_RESPONSIBILITY", "QUALITY_SEVERITY"})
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
    """退款表单移除退役的责任方字段，保留日期和固定支出流向。"""
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        rows = connection.execute(
            text(
                "SELECT field_key, field_type, is_active, options FROM order_form_fields "
                "WHERE order_type_code = 'REFUND'"
            )
        ).fetchall()
        by_key = {r[0]: r for r in rows}
        assert "refund_responsibility" not in by_key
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
    assert any(key["column_names"] == ["team_id", "user_id", "scope", "key"] for key in keys)
    with engine.connect() as connection:
        description = connection.scalar(text("SELECT description FROM order_type_defs WHERE code = 'HS'"))
        assert description == "现有自定义说明"


def test_upgrade_form_input_rules_preserves_fields(migration_db):
    engine, _, env = migration_db
    with engine.begin() as connection:
        count = connection.scalar(text("SELECT count(*) FROM order_form_fields"))
        connection.execute(text("DROP TABLE calibration_corrections"))
        connection.execute(text("ALTER TABLE reconciliations DROP COLUMN adjust_balance, DROP COLUMN calibration_flow_ids"))
        connection.execute(text("DROP TABLE list_view_preferences"))
        connection.execute(text("ALTER TABLE order_form_section_labels DROP COLUMN layout"))
        connection.execute(text("ALTER TABLE order_form_fields DROP COLUMN input_rules"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0016'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert "list_view_preferences" in inspect(engine).get_table_names()
        assert "calibration_corrections" in inspect(engine).get_table_names()
        assert {"adjust_balance", "calibration_flow_ids"} <= _column_names(engine, "reconciliations")
        assert "layout" in _column_names(engine, "order_form_section_labels")
        assert connection.scalar(text("SELECT count(*) FROM order_form_fields WHERE input_rules IS NULL")) == count > 0


def test_active_migration_chain_is_single_current_baseline():
    """活动迁移只有一条连续的基线和增量版本链。"""
    result = _alembic({}, "heads")
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.strip() == f"{EXPECTED_HEAD} (head)"

    active_dir = BACKEND_DIR / "alembic" / "squashed_versions"
    active_files = sorted(path.name for path in active_dir.glob("*.py"))
    assert active_files == [
        "0001_current_schema_baseline.py", "0002_dictionary_codes.py", "0003_profit_rule_periods.py",
        "0004_profit_rule_codes.py", "0005_deposit_partially_lost.py", "0006_remove_orderedit_config.py",
        "0007_cashflow_entry_source.py", "0008_consolidated.py", "0009_studio_cashflow_deletion.py",
        "0010_lead_status_label.py", "0011_consolidated.py", "0012_custom_roles.py",
        "0013_consolidated_query_indexes.py", "0014_wechat_archive.py", "0015_artwork.py",
        "0016_game_catalog.py", "0017_form_input_rules.py", "0018_profit_rule_directions.py",
        "0019_weibo_products.py", "0020_weibo_and_team_profiles.py", "0021_payment_proof_fields.py",
        "0022_remove_expense_proof.py", "0023_customer_lead_followup.py", "0024_order_operators.py",
        "0025_account_daily.py",
    ]


def test_0020_assigns_legacy_rows_to_only_active_team(migration_db):
    import runpy

    engine, _target, _env = migration_db
    assign = runpy.run_path(str(BACKEND_DIR / "alembic/squashed_versions/0020_weibo_and_team_profiles.py"))["_assign_existing_history"]
    with engine.begin() as connection:
        team_id = connection.scalar(text("INSERT INTO teams (code, name, is_active) VALUES ('legacy_team', '历史工作室', true) RETURNING id"))
        before = connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL"))
        assert before > 0
        connection.execute(text("CREATE TABLE payroll_adjustments (id integer PRIMARY KEY, team_id integer)"))
        assign(connection)
        assert connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id = :team"), {"team": team_id}) == before
        assert connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL")) == 0
        assign(connection)


def test_0020_refuses_ambiguous_legacy_team_assignment(migration_db):
    import runpy

    engine, _target, _env = migration_db
    assign = runpy.run_path(str(BACKEND_DIR / "alembic/squashed_versions/0020_weibo_and_team_profiles.py"))["_assign_existing_history"]
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO teams (code, name, is_active) VALUES ('legacy_a', '甲', true), ('legacy_b', '乙', true)"))
        before = connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL"))
        assert before > 0
        with pytest.raises(RuntimeError, match="不唯一"):
            assign(connection)
        assert connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL")) == before


def test_0020_single_workspace_preserves_admin_and_staff(migration_db):
    import runpy

    engine, _target, _env = migration_db
    assign = runpy.run_path(str(BACKEND_DIR / "alembic/squashed_versions/0020_weibo_and_team_profiles.py"))["_assign_existing_history"]
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO teams (id, code, name, is_active)
            VALUES (1, 'team_01', '宜游轩', true)
        """))
        connection.execute(text("""
            INSERT INTO users (username, display_name, password_hash, role, owner_scope,
                               pool_ids, team_ids, is_active, must_change_password)
            VALUES ('admin', '管理', 'dummy', 'CUSTOM_SUPER_ADMIN', 'ALL', '[]', '[]', true, false),
                   ('staff', '员工', 'dummy', 'OPERATOR', 'TEAM', '[]', '[2]', true, false)
        """))
        with pytest.raises(RuntimeError, match="人员归属"):
            assign(connection)
        connection.execute(text("UPDATE users SET team_ids='[1]' WHERE username='staff'"))
        snapshot = text("SELECT to_jsonb(u) FROM users u ORDER BY id")
        before = connection.execute(snapshot).all()
        count = connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL"))
        assert count > 0
        assign(connection)
        assign(connection)
        assert connection.execute(snapshot).all() == before
        assert connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id=1")) == count
        assert connection.scalar(text("SELECT count(*) FROM teams")) == 1


def test_0020_bridge_preserves_legacy_weibo_and_is_repeatable(migration_db):
    from scripts.maintenance.bridge_team_weibo_0020 import apply_bridge

    engine, _target, _env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0020'"))
        connection.execute(text("DROP TABLE weibo_product_reads, weibo_products"))
        connection.execute(text("CREATE TABLE weibo_products (goods varchar(18) PRIMARY KEY, team_id integer REFERENCES teams(id), cost numeric(18,2))"))
        connection.execute(text("CREATE TABLE weibo_product_reads (goods varchar(18) REFERENCES weibo_products(goods), user_id integer REFERENCES users(id), team_id integer REFERENCES teams(id), alert_id varchar(36), PRIMARY KEY(goods, user_id))"))
        team_id = connection.scalar(text("INSERT INTO teams (code, name, is_active) VALUES ('bridge_only', '唯一团队', true) RETURNING id"))
        connection.execute(text("INSERT INTO users (id, username, display_name, password_hash, role, owner_scope, pool_ids, team_ids, is_active, must_change_password) VALUES (9001, 'bridge_user', '演练', 'dummy', 'ADMIN', 'ALL', '[]', '[]', true, false)"))
        connection.execute(text("INSERT INTO weibo_products (goods, cost) VALUES ('00123', 123.45)"))
        connection.execute(text("INSERT INTO weibo_product_reads (goods, user_id, alert_id) VALUES ('00123', 9001, 'alert')"))
        apply_bridge(connection)
        apply_bridge(connection)
        row = connection.execute(text("SELECT p.goods, p.cost, r.user_id, r.alert_id FROM weibo_products p JOIN weibo_product_reads r ON r.product_id = p.row_id")).one()
        assert (row.goods, str(row.cost), row.user_id, row.alert_id) == ('00123', '123.45', 9001, 'alert')
        assert connection.scalar(text("SELECT team_id FROM weibo_product_reads WHERE goods = '00123'")) == team_id
        assert connection.scalar(text("SELECT team_ids FROM users WHERE id = 9001")) == [team_id]
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0020"


def test_0020_bridge_conflict_rolls_back(migration_db):
    from scripts.maintenance.bridge_team_weibo_0020 import apply_bridge

    engine, _target, _env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0020'"))
        connection.execute(text("INSERT INTO teams (code, name, is_active) VALUES ('bridge_a', '甲', true), ('bridge_b', '乙', true)"))
        before = connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL"))
    with pytest.raises(RuntimeError, match="不唯一"):
        with engine.begin() as connection:
            apply_bridge(connection)
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM option_sets WHERE team_id IS NULL")) == before
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0020"


def test_0020_bridge_orphan_read_rolls_back_schema_changes(migration_db):
    from scripts.maintenance.bridge_team_weibo_0020 import apply_bridge

    engine, _target, _env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0020'"))
        connection.execute(text("DROP TABLE weibo_product_reads, weibo_products"))
        connection.execute(text("CREATE TABLE weibo_products (goods varchar(18) PRIMARY KEY, team_id integer REFERENCES teams(id))"))
        connection.execute(text("CREATE TABLE weibo_product_reads (goods varchar(18), user_id integer, team_id integer REFERENCES teams(id), PRIMARY KEY(goods, user_id))"))
        connection.execute(text("INSERT INTO weibo_product_reads (goods, user_id) VALUES ('orphan', 1)"))
    with pytest.raises(RuntimeError, match="缺少同工作室商品"):
        with engine.begin() as connection:
            apply_bridge(connection)
    assert "row_id" not in _column_names(engine, "weibo_products")
    assert "product_id" not in _column_names(engine, "weibo_product_reads")
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT goods FROM weibo_product_reads")) == "orphan"


def test_0020_bridge_cli_rejects_nonlocal_target(tmp_path):
    backup = tmp_path / "backup.dump"
    backup.write_bytes(b"PGDMP")
    result = subprocess.run(
        [sys.executable, "-m", "scripts.maintenance.bridge_team_weibo_0020", "--apply", "--backup", str(backup), "--backup-restored-confirmed"],
        cwd=BACKEND_DIR, env={**os.environ, "ERP_0020_BRIDGE_URL": "postgresql://user@remote.example/heijin_erp_dev"},
        capture_output=True, text=True, check=False,
    )
    assert result.returncode != 0
    assert "只允许本机" in result.stderr


def test_upgrade_0019_shares_products_and_preserves_per_user_reads(migration_0001_db):
    """基线及 0018 增量同建微博商品和账号已读记录，重放保留商品与两名员工的已读状态。"""
    from app.domain.users import User

    engine, env = migration_0001_db
    assert {"weibo_products", "weibo_product_reads"} <= set(inspect(engine).get_table_names())
    before = _alembic(env, "upgrade", "0018")
    assert before.returncode == 0, before.stderr
    with engine.begin() as connection:
        # 在隔离库还原 0018 的旧结构和两个既有账号。
        connection.execute(text("DROP TABLE weibo_product_reads, weibo_products"))
        user_ids = connection.scalars(User.__table__.insert().returning(User.id), [
            {"username": name, "display_name": name, "password_hash": "fixture"}
            for name in ("migration-weibo-a", "migration-weibo-b")
        ]).all()

    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    schema = inspect(engine)
    assert schema.get_pk_constraint("weibo_products")["constrained_columns"] == ["row_id"]
    assert schema.get_pk_constraint("weibo_product_reads")["constrained_columns"] == ["row_id"]
    with engine.begin() as connection:
        connection.execute(text("""
            INSERT INTO weibo_products (goods, capture, cost, created_by, updated_by)
            VALUES ('830001', '{"goods":"830001"}', 1050.20, 'test', 'test')
        """))
        connection.execute(text("""
            INSERT INTO weibo_product_reads (product_id, goods, user_id, alert_id)
            SELECT row_id, '830001', :user_id, 'price-change' FROM weibo_products WHERE goods = '830001'
        """), [{"user_id": user_id} for user_id in user_ids])
        connection.execute(text("UPDATE alembic_version SET version_num = '0018'"))
    replay = _alembic(env, "upgrade", "head")
    assert replay.returncode == 0, replay.stderr
    with engine.begin() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD
        assert connection.scalar(text("SELECT capture->>'goods' FROM weibo_products WHERE cost = 1050.20")) == "830001"
        reads = text("SELECT user_id FROM weibo_product_reads WHERE alert_id = 'price-change' AND read_at IS NOT NULL")
        assert set(connection.scalars(reads)) == set(user_ids)
        connection.execute(text("DELETE FROM users WHERE id=:id"), {"id": user_ids[0]})
        assert connection.scalars(reads).all() == [user_ids[1]]
        connection.execute(text("DELETE FROM weibo_products WHERE goods = '830001'"))
        assert connection.scalar(text("SELECT count(*) FROM weibo_product_reads")) == 0


@pytest.mark.parametrize(("old_label", "expected_label"), [("未结算", "待跟进"), ("自定义待处理", "自定义待处理")])
def test_lead_status_migration_updates_only_legacy_open_label(migration_db, old_label, expected_label):
    engine, _target, env = migration_db
    legacy = [
        {"value": "OPEN", "label": old_label, "extra": "keep"},
        {"value": "CONVERTED", "label": "自定义已转化"},
        {"value": "CUSTOM", "label": "保留"},
    ]
    with engine.begin() as connection:
        connection.execute(text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='LEAD_STATUS'"), {"options": json.dumps(legacy, ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num='0009'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        result = connection.scalar(text("SELECT options FROM option_sets WHERE code='LEAD_STATUS'"))
    assert result == [{**legacy[0], "label": expected_label}, *legacy[1:]]


def test_fresh_database_seeds_current_lead_status(migration_db):
    engine, _target, _env = migration_db
    with engine.connect() as connection:
        options = connection.scalar(text("SELECT options FROM option_sets WHERE code='LEAD_STATUS'"))
    assert next(item["label"] for item in options if item["value"] == "OPEN") == "待跟进"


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


def test_downgrade_and_upgrade_roundtrip(migration_db, migration_0001_db):
    engine, target, env = migration_db
    blocked = _alembic(env, "downgrade", "0001")
    assert blocked.returncode != 0 and "须还原迁移前备份" in blocked.stderr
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
    """账号状态 CHECK 含 WAITING 而不含 IN_STOCK，库存状态由账号状态推导。"""
    engine, _target, _env = migration_db
    cols = _column_names(engine, "stocks")
    assert "inventory_status" not in cols and "pending_order_type" in cols
    checks = inspect(engine).get_check_constraints("stocks")
    status_clause = next(
        c["sqltext"]
        for c in checks
        if "inventory_status" not in c["sqltext"]
        and all(v in c["sqltext"] for v in ("WAITING", "SOLD", "VOID"))
    )
    assert "WAITING" in status_clause, "status 应已更名为 WAITING"
    assert "IN_STOCK" not in status_clause, "旧 IN_STOCK 应从 status CHECK 移除"
    clause = _check_clauses(engine, "stocks")
    assert "'PENDING'" not in clause
    for value in ("WAITING", "SOLD", "VOID"):
        assert f"'{value}'" in clause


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


def test_0014_creates_sync_task_tables_without_changing_existing_messages(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text('DROP TABLE wechat_sync_task_items'))
        connection.execute(text('DROP TABLE wechat_sync_tasks'))
        cid = connection.scalar(text("INSERT INTO wechat_conversations (owner_id,account,source_id,name,kind,created_by,updated_by) VALUES (1,'wx','history','历史','PRIVATE','test','test') RETURNING id"))
        connection.execute(text("INSERT INTO wechat_messages (conversation_id,source_id,sent_at,sender,kind,content) VALUES (:cid,'1',123,'customer','text','原消息')"), {'cid': cid})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert {'wechat_sync_tasks', 'wechat_sync_task_items'} <= set(inspect(engine).get_table_names())
        assert connection.scalar(text('SELECT content FROM wechat_messages WHERE conversation_id=:cid'), {'cid': cid}) == '原消息'
        assert connection.scalar(text('SELECT version_num FROM alembic_version')) == EXPECTED_HEAD


@pytest.fixture()
def wechat_0014_db(migration_db):
    """旧微信补丁只接受 0014，在隔离库还原该历史前提。"""
    engine, _, _ = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num = '0014'"))
    return migration_db


def test_local_sync_task_repair_is_idempotent_and_preserves_data(wechat_0014_db, tmp_path, monkeypatch):
    from scripts.maintenance import ensure_wechat_sync_tasks as repair
    engine, _target, _env = wechat_0014_db
    monkeypatch.setattr(repair, 'validate_local_dev_url', lambda _value: None)
    backup = tmp_path / 'backup.dump'; backup.write_bytes(b'PGDMP-test-only')
    with engine.begin() as connection:
        connection.execute(text('DROP TABLE wechat_sync_task_items'))
        connection.execute(text('DROP TABLE wechat_sync_tasks'))
        cid = connection.scalar(text("INSERT INTO wechat_conversations (owner_id,account,source_id,name,kind,created_by,updated_by) VALUES (1,'wx','repair','保留','PRIVATE','test','test') RETURNING id"))
    assert repair.ensure_schema(engine)['missing'] == ['wechat_sync_tasks', 'wechat_sync_task_items']
    assert repair.ensure_schema(engine, apply=True, backup=backup)['missing'] == []
    assert repair.ensure_schema(engine, apply=True, backup=backup)['missing'] == []
    with engine.connect() as connection:
        assert connection.scalar(text('SELECT name FROM wechat_conversations WHERE id=:cid'), {'cid': cid}) == '保留'


def test_local_sync_task_repair_rejects_incompatible_table_without_changes(wechat_0014_db, tmp_path, monkeypatch):
    from scripts.maintenance import ensure_wechat_sync_tasks as repair
    engine, _target, _env = wechat_0014_db
    monkeypatch.setattr(repair, 'validate_local_dev_url', lambda _value: None)
    backup = tmp_path / 'backup.dump'; backup.write_bytes(b'PGDMP-test-only')
    with engine.begin() as connection:
        connection.execute(text('DROP TABLE wechat_sync_task_items'))
        connection.execute(text('ALTER TABLE wechat_sync_tasks DROP COLUMN device_id'))
    with pytest.raises(ValueError, match='字段'):
        repair.ensure_schema(engine, apply=True, backup=backup)
    assert 'wechat_sync_task_items' not in inspect(engine).get_table_names()


def test_0014_preserves_existing_custom_role_permissions(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO custom_roles (code, name, permissions, is_active, is_deleted) VALUES ('CUSTOM_WX_MIG', '微信迁移角色', CAST('[\"customer.read\"]' AS json), true, false)"))
        connection.execute(text('ALTER TABLE wechat_ai_usage DROP COLUMN operation_group'))
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        permissions = connection.scalar(text("SELECT permissions FROM custom_roles WHERE code='CUSTOM_WX_MIG'"))
        assert permissions == ['customer.read']
        assert connection.scalar(text('SELECT version_num FROM alembic_version')) == EXPECTED_HEAD
        assert 'operation_group' in _column_names(engine, 'wechat_ai_usage')


def test_0014_preserves_configured_builtin_role_permissions(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        for code in ('OPERATOR', 'EMPLOYEE', 'FINANCE'):
            connection.execute(text("""
                INSERT INTO custom_roles (code, name, permissions, is_active, is_deleted)
                VALUES (:code, :code, CAST('["customer.read"]' AS json), true, false)
                ON CONFLICT (code) DO UPDATE SET permissions = CAST('["customer.read"]' AS json)
            """), {'code': code})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        roles = dict(connection.execute(text("SELECT code, permissions FROM custom_roles WHERE code IN ('OPERATOR', 'EMPLOYEE', 'FINANCE')")).all())
        for code in ('OPERATOR', 'EMPLOYEE', 'FINANCE'):
            assert roles[code] == ['customer.read']


def test_0014_followups_upgrade_preserves_existing_options_and_records(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text('DROP TABLE wechat_followups'))
        connection.execute(text("UPDATE option_sets SET options=CAST('[{\"value\":\"custom_01\",\"label\":\"自定义状态\"}]' AS json) WHERE code='WECHAT_FOLLOWUP_STATUS'"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    first = _alembic(env, 'upgrade', 'head')
    assert first.returncode == 0, first.stderr
    with engine.begin() as connection:
        cid = connection.scalar(text("INSERT INTO wechat_conversations (owner_id,account,source_id,name,kind,created_by,updated_by) VALUES (1,'wx','c','会话','PRIVATE','test','test') RETURNING id"))
        rid = connection.scalar(text("INSERT INTO wechat_followups (conversation_id,status_code,status_label_snapshot,note,actor_user_id,created_by) VALUES (:cid,'custom_01','自定义状态','原记录',1,'test') RETURNING id"), {'cid':cid})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    second = _alembic(env, 'upgrade', 'head')
    assert second.returncode == 0, second.stderr
    with engine.connect() as connection:
        assert connection.scalar(text('SELECT note FROM wechat_followups WHERE id=:id'), {'id':rid}) == '原记录'
        assert connection.scalar(text("SELECT options FROM option_sets WHERE code='WECHAT_FOLLOWUP_STATUS'")) == [{'value':'custom_01','label':'自定义状态'}]


@pytest.mark.parametrize('reserved', ['__KEEP__', '__CLEAR__'])
def test_0014_rejects_reserved_followup_codes_without_overwriting(migration_db, reserved):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='WECHAT_FOLLOWUP_STATUS'"),
                           {'options': json.dumps([{'value':reserved,'label':'旧配置'}], ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode != 0 and '保留编码' in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT options FROM option_sets WHERE code='WECHAT_FOLLOWUP_STATUS'")) == [{'value':reserved,'label':'旧配置'}]
        assert connection.scalar(text('SELECT version_num FROM alembic_version')) == '0013'


def test_0014_adds_lead_data_to_existing_archive_and_preserves_existing_values(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE wechat_analyses DROP COLUMN lead_data"))
        conversation_id = connection.scalar(text("""
            INSERT INTO wechat_conversations (owner_id, account, source_id, name, kind, created_by, updated_by)
            VALUES (1, 'migrate', 'legacy', '旧群', 'GROUP', 'test', 'test') RETURNING id
        """))
        analysis_id = connection.scalar(text("""
            INSERT INTO wechat_analyses (conversation_id, summary, evidence_ids, message_ids, manual_summary, status, kind, created_by, updated_by)
            VALUES (:cid, '旧摘要', '[]', '[]', '人工确认', 'COMPLETE', 'BATCH_SUMMARY', 'test', 'test') RETURNING id
        """), {'cid': conversation_id})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    first = _alembic(env, 'upgrade', 'head')
    assert first.returncode == 0, first.stderr
    with engine.begin() as connection:
        row = connection.execute(text('SELECT summary, manual_summary, lead_data FROM wechat_analyses WHERE id=:id'), {'id': analysis_id}).one()
        assert row == ('旧摘要', '人工确认', None)
        connection.execute(text("UPDATE wechat_analyses SET lead_data=CAST('{\"intention\":\"HIGH\"}' AS json) WHERE id=:id"), {'id': analysis_id})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    second = _alembic(env, 'upgrade', 'head')
    assert second.returncode == 0, second.stderr
    with engine.connect() as connection:
        row = connection.execute(text('SELECT summary, manual_summary, lead_data FROM wechat_analyses WHERE id=:id'), {'id': analysis_id}).one()
        assert row == ('旧摘要', '人工确认', {'intention': 'HIGH'})


def test_0014_adds_rule_snapshot_without_overwriting_existing_tasks(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text('ALTER TABLE wechat_batch_analyses DROP COLUMN rule_snapshot'))
        task_id = connection.scalar(text("INSERT INTO wechat_batch_analyses (owner_id, created_by, updated_by) VALUES (1, 'test', 'test') RETURNING id"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    first = _alembic(env, 'upgrade', 'head')
    assert first.returncode == 0, first.stderr
    with engine.begin() as connection:
        assert connection.scalar(text('SELECT rule_snapshot FROM wechat_batch_analyses WHERE id=:id'), {'id': task_id}) is None
        connection.execute(text('UPDATE wechat_batch_analyses SET rule_snapshot=CAST(:snapshot AS json) WHERE id=:id'), {'id': task_id, 'snapshot': '{"revision":1,"business_types":[]}'})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    second = _alembic(env, 'upgrade', 'head')
    assert second.returncode == 0, second.stderr
    with engine.connect() as connection:
        assert connection.scalar(text('SELECT rule_snapshot FROM wechat_batch_analyses WHERE id=:id'), {'id': task_id}) == {'revision': 1, 'business_types': []}


def test_0014_adds_batch_input_snapshot_without_changing_existing_progress(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        for column in ('input_snapshot', 'summary_analysis_id', 'analysis_model'):
            connection.execute(text(f'ALTER TABLE wechat_batch_analysis_items DROP COLUMN {column}'))
        cid = connection.scalar(text("INSERT INTO wechat_conversations (owner_id,account,source_id,name,kind,created_by,updated_by) VALUES (1,'wx','legacy','旧会话','PRIVATE','test','test') RETURNING id"))
        bid = connection.scalar(text("INSERT INTO wechat_batch_analyses (owner_id,created_by,updated_by) VALUES (1,'test','test') RETURNING id"))
        iid = connection.scalar(text("INSERT INTO wechat_batch_analysis_items (batch_id,conversation_id,max_message_id,cursor,part_ids,total,processed,status) VALUES (:bid,:cid,12,8,'[7]',12,8,'RUNNING') RETURNING id"), {'bid': bid, 'cid': cid})
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, 'upgrade', 'head')
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        row = connection.execute(text('SELECT cursor,part_ids,processed,status,input_snapshot,summary_analysis_id,analysis_model FROM wechat_batch_analysis_items WHERE id=:id'), {'id': iid}).one()
        assert row == (8, [7], 8, 'RUNNING', None, None, None)
        fks = inspect(connection).get_foreign_keys('wechat_batch_analysis_items')
        assert any(fk['constrained_columns'] == ['summary_analysis_id'] and fk['referred_table'] == 'wechat_analyses'
                   and fk['options'].get('ondelete') == 'SET NULL' for fk in fks)


def test_local_batch_snapshot_repair_checks_then_adds_columns_without_changing_tasks(wechat_0014_db, monkeypatch, tmp_path):
    from scripts.maintenance import ensure_wechat_batch_snapshot as repair
    engine, _target, _env = wechat_0014_db
    monkeypatch.setattr(repair, 'validate_local_dev_url', lambda _url: None)
    backup = tmp_path / 'test.dump'
    backup.write_bytes(b'PGDMP-test-marker')  # 仅测试门禁，实际备份须单独验证恢复。
    with engine.begin() as connection:
        for column in ('input_snapshot', 'summary_analysis_id', 'analysis_model'):
            connection.execute(text(f'ALTER TABLE wechat_batch_analysis_items DROP COLUMN {column}'))
        cid = connection.scalar(text("INSERT INTO wechat_conversations (owner_id,account,source_id,name,kind,created_by,updated_by) VALUES (1,'wx','patch','旧会话','PRIVATE','test','test') RETURNING id"))
        bid = connection.scalar(text("INSERT INTO wechat_batch_analyses (owner_id,created_by,updated_by) VALUES (1,'test','test') RETURNING id"))
        iid = connection.scalar(text("INSERT INTO wechat_batch_analysis_items (batch_id,conversation_id,max_message_id,cursor,part_ids,total,processed,status) VALUES (:bid,:cid,12,8,'[7]',12,8,'RUNNING') RETURNING id"), {'bid': bid, 'cid': cid})
    assert repair.ensure_schema(engine)['missing'] == ['input_snapshot', 'summary_analysis_id', 'analysis_model']
    assert 'input_snapshot' not in _column_names(engine, 'wechat_batch_analysis_items')
    assert repair.ensure_schema(engine, apply=True, backup=backup)['missing'] == []
    assert repair.ensure_schema(engine, apply=True, backup=backup)['missing'] == []
    with engine.connect() as connection:
        assert connection.execute(text('SELECT cursor,part_ids,processed,status FROM wechat_batch_analysis_items WHERE id=:id'), {'id': iid}).one() == (8, [7], 8, 'RUNNING')
        assert connection.scalar(text('SELECT version_num FROM alembic_version')) == '0014'


def test_local_batch_snapshot_repair_rejects_incompatible_existing_column(wechat_0014_db, monkeypatch, tmp_path):
    from scripts.maintenance import ensure_wechat_batch_snapshot as repair
    engine, _target, _env = wechat_0014_db
    monkeypatch.setattr(repair, 'validate_local_dev_url', lambda _url: None)
    backup = tmp_path / 'test.dump'
    backup.write_bytes(b'PGDMP-test-marker')
    with engine.begin() as connection:
        connection.execute(text('ALTER TABLE wechat_batch_analysis_items DROP COLUMN analysis_model'))
        connection.execute(text('ALTER TABLE wechat_batch_analysis_items DROP COLUMN input_snapshot'))
        connection.execute(text('ALTER TABLE wechat_batch_analysis_items ADD COLUMN input_snapshot TEXT'))
    with pytest.raises(ValueError):
        repair.ensure_schema(engine, apply=True, backup=backup)
    assert 'analysis_model' not in _column_names(engine, 'wechat_batch_analysis_items')

def test_payment_proof_upgrade_preserves_team_configuration(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0020'"))
        connection.execute(text("UPDATE order_form_fields SET required=true, sort_order=0, is_active=false "
                                "WHERE order_type_code='HS' AND field_key='proof_images'"))
        connection.execute(text("DELETE FROM order_form_fields WHERE order_type_code LIKE 'SALE%' AND field_key LIKE '%proof_images'"))
        connection.execute(text("INSERT INTO teams (code, name, is_active) VALUES ('proof_team', '新团队', true)"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert connection.execute(text("SELECT required, is_active, section, sort_order FROM order_form_fields "
            "WHERE team_id IS NULL AND order_type_code='HS' AND field_key='proof_images'")).one() == (True, False, "FINANCE", 3060)
        assert connection.scalar(text("SELECT count(*) FROM order_form_fields WHERE "
                                      "field_key='expense_proof_images' AND NOT is_custom")) == 0
        for owner in ("team_id IS NULL", "team_id IS NOT NULL"):
            rows = connection.execute(text("SELECT field_key, section, sort_order, required, is_active FROM order_form_fields "
                "WHERE order_type_code IN ('SALEREC','SALETH','SALEDG') AND field_key LIKE '%proof_images' AND " + owner)).all()
            assert len(rows) == 6
            assert all(not row.required and row.is_active for row in rows)
            assert sum(row.field_key == "proof_images" and row.section == "FINANCE" and row.sort_order == 2150 for row in rows) == 3

        for scope in ("FUNDDEPOSIT", "FUNDRELEASE", "FUNDLOSS", "FUNDTRANSFER", "FUNDRECON", "FUNDPAYROLL",
                      "INVREBATE", "INSTPAY", "INSTSETTLE", "INSTCANCEL", "INVCANCEL", "INVREFUND", "ORDERCANC"):
            rows = connection.execute(text("SELECT field_key, required, is_active FROM order_form_fields "
                "WHERE order_type_code=:scope AND section='FINANCE' AND team_id IS NULL ORDER BY sort_order DESC"),
                {"scope": scope}).all()
            assert rows[0] == ("proof_images", False, True), scope


def test_upgrade_0023_preserves_existing_lead_without_assignment(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE customer_leads DROP COLUMN followup_user_id, DROP COLUMN next_followup_date"))
        connection.execute(text("INSERT INTO customer_leads (lead_no, status, created_by, updated_by) VALUES ('LEGACY0023', 'OPEN', 'test', 'test')"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0022'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        row = connection.execute(text("SELECT status, followup_user_id, next_followup_date FROM customer_leads WHERE lead_no = 'LEGACY0023'")).one()
        assert tuple(row) == ("OPEN", None, None)
    assert "ix_customer_leads_followup" in {index["name"] for index in inspect(engine).get_indexes("customer_leads")}


def test_upgrade_0024_preserves_operators_and_fills_only_empty_orders(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("CREATE INDEX ix_weibo_settings_team_id ON weibo_settings(team_id)"))
        connection.execute(text("CREATE INDEX ix_weibo_state_revisions_team_id ON weibo_state_revisions(team_id)"))
        connection.execute(text("CREATE INDEX ix_wechat_batch_analysis_items_batch_id ON wechat_batch_analysis_items(batch_id)"))
        connection.execute(text("CREATE INDEX ix_wechat_conversation_customers_conversation_id ON wechat_conversation_customers(conversation_id)"))
        connection.execute(text("CREATE INDEX ix_orders_account_id ON orders(account_id)"))
        connection.execute(text("CREATE INDEX ix_balance_snapshots_pool_date ON balance_snapshots(pool_id,snapshot_on)"))
        connection.execute(text("ALTER TABLE orders ADD COLUMN owner_id INTEGER"))
        connection.execute(text("""
            INSERT INTO orders (order_no, order_type, trade_date, status, owner_id, form_extra, created_by, updated_by)
            VALUES ('HS0001','HS',current_date,'ACTIVE',3,NULL,'test','test'),
                   ('TH0002','TH',current_date,'ACTIVE',4,'{"business_responsible_ids": [], "memo": "x"}','test','test'),
                   ('DG0003','DG',current_date,'ACTIVE',5,'{"business_responsible_ids": [1,2]}','test','test')
        """))
        connection.execute(text("UPDATE alembic_version SET version_num = '0023'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    _assert_unique_indexes_only(engine)
    assert "owner_id" not in {c["name"] for c in inspect(engine).get_columns("orders")}
    with engine.connect() as connection:
        values = dict(connection.execute(text("SELECT order_no, form_extra FROM orders")).all())
        assert values["HS0001"] == {"business_responsible_ids": [3]}
        assert values["TH0002"] == {"business_responsible_ids": [4], "memo": "x"}
        assert values["DG0003"] == {"business_responsible_ids": [1, 2]}


def test_upgrade_0024_guards_historical_values_before_removing_retired_columns(migration_db):
    engine, _target, env = migration_db
    retired = {
        "customers": ("merged_reason", "text"),
        "attachments": ("attachment_no", "varchar(32) UNIQUE"),
        "pools": ("pool_type", "varchar(32) DEFAULT 'OTHER'"),
    }
    with engine.begin() as conn:
        for table, (column, kind) in retired.items():
            assert column not in _column_names(engine, table)
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {kind}"))
        conn.execute(text("""
            INSERT INTO pools (code, name, pool_type, status, is_default, sort_order, created_by, updated_by)
            VALUES ('legacy_guard', '旧账户', 'INVEST', 'ACTIVE', false, 0, 'test', 'test')
        """))
        conn.execute(text("UPDATE alembic_version SET version_num = '0023'"))
    failed = _alembic(env, "upgrade", "head")
    assert failed.returncode != 0 and "pools.pool_type" in failed.stderr
    with engine.begin() as conn:
        assert conn.scalar(text("SELECT pool_type FROM pools WHERE code='legacy_guard'")) == "INVEST"
        assert "attachment_no" in _column_names(engine, "attachments")
        conn.execute(text("UPDATE pools SET pool_type='OTHER' WHERE code='legacy_guard'"))
        conn.execute(text("""
            INSERT INTO customers (customer_no, display_name, status, merged_reason, created_by, updated_by)
            VALUES ('legacy_guard', '旧客户', 'MERGED', '重复建档', 'test', 'test')
        """))
    failed = _alembic(env, "upgrade", "head")
    assert failed.returncode != 0 and "customers.merged_reason" in failed.stderr
    with engine.begin() as conn:
        assert conn.scalar(text("SELECT merged_reason FROM customers WHERE customer_no='legacy_guard'")) == "重复建档"
        conn.execute(text("UPDATE customers SET merged_reason=NULL WHERE customer_no='legacy_guard'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    for table, (column, _) in retired.items():
        assert column not in _column_names(engine, table)
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT name FROM pools WHERE code='legacy_guard'")) == "旧账户"


@pytest.mark.parametrize("populated", ["pending_installment_payments", "pending_installment_cancellations", "payroll_adjustments"])
def test_upgrade_0024_drops_only_empty_retired_tables(migration_db, populated):
    engine, _, env = migration_db
    tables = {"pending_installment_payments", "pending_installment_cancellations", "payroll_adjustments"}
    assert tables.isdisjoint(inspect(engine).get_table_names())
    with engine.begin() as conn:
        for table in tables:
            conn.execute(text(f"CREATE TABLE {table} (id integer PRIMARY KEY)"))
        conn.execute(text(f"INSERT INTO {populated} VALUES (42)"))
        conn.execute(text("UPDATE alembic_version SET version_num = '0023'"))
    failed = _alembic(env, "upgrade", "head")
    assert failed.returncode != 0 and f"{populated} 存在历史记录" in failed.stderr
    assert tables.issubset(inspect(engine).get_table_names())
    with engine.begin() as conn:
        assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0023"
        assert conn.scalar(text(f"SELECT id FROM {populated}")) == 42
        conn.execute(text(f"DELETE FROM {populated}"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    assert tables.isdisjoint(inspect(engine).get_table_names())


def test_upgrade_0024_derives_stock_and_retires_only_obsolete_options(migration_db):
    from app.settings.field_definitions.catalog_seed import accounting_attribute_options
    from app.shared.options.fixed_option_codes import RETIRED_OPTION_CODES

    engine, _, env = migration_db
    old = {"business_mode", "inventory_type", "inventory_status", "value_added_service"}
    assert old.isdisjoint(_column_names(engine, "stocks"))
    with engine.begin() as conn:
        assert not set(conn.scalars(text("SELECT code FROM option_sets"))) & RETIRED_OPTION_CODES
        conn.execute(text("""INSERT INTO document_sequences(sequence_key,prefix,padding,current_value)
                             VALUES ('QUALITY_ISSUE','Q',4,0),('IMPORT','I',4,17),
                                    ('INSTALLMENT','IN',4,1),('ATTACHMENT','AT',4,2)"""))
        conn.execute(text("""INSERT INTO audit_logs(id,occurred_at,actor,action,entity_type,entity_id) VALUES
            (3420,'2026-12-05 20:32:56.409875','test','IMPORT_CORRECTION','cashflow','target'),
            (3421,'2026-12-05 20:32:56.409876','test','IMPORT_CORRECTION','cashflow','keep-time'),
            (3422,'2026-12-05 20:32:56.409875','test','ORDER_CREATE','cashflow','keep-action'),
            (3423,'2026-12-05 20:32:56.409875','test','IMPORT_CORRECTION','deposit','keep-entity')"""))
        conn.execute(text("""INSERT INTO audit_logs(actor,action,entity_type,entity_id)
                             VALUES ('test','IMPORT_MAP','import','historical-map')"""))
        conn.execute(text("""UPDATE option_sets SET options=json_build_array(
            json_build_object('value',CASE code WHEN 'AUDIT_ACTION' THEN 'IMPORT_MAP' ELSE 'QUALITY_ISSUE' END),
            json_build_object('value','KEEP')) WHERE code IN ('AUDIT_ACTION','SEQUENCE_KEY')"""))
        conn.execute(text("""ALTER TABLE stocks DROP COLUMN pending_order_type,
            ADD COLUMN business_mode text, ADD COLUMN inventory_type text,
            ADD COLUMN inventory_status text, ADD COLUMN value_added_service text"""))
        stock = conn.scalar(text("""INSERT INTO stocks
            (status, cost_amount, business_mode, inventory_type, inventory_status, created_by, updated_by)
            VALUES ('WAITING', 123, 'SELF', 'PICKUP', 'IN_STOCK', 'test','test') RETURNING id"""))
        conn.execute(text("""INSERT INTO orders
            (order_no, order_type, trade_date, status, account_id, created_by, updated_by)
            VALUES ('HS0001','HS',current_date,'ACTIVE',:stock,'test','test')"""), {"stock": stock})
        conn.execute(text("""INSERT INTO option_sets(code, label, options, created_by, updated_by)
            VALUES ('POOL_TYPE','旧用途','[]','test','test'),('IMPORT_BATCH_STATUS','旧导入','[]','test','test'),
                   ('COMMISSION_MODE','旧佣金方式','[]','test','test'),('COMMISSION_PAYER','旧承担方','[]','test','test'),
                   ('DELIVERY_MODE','旧字典','[{"value": "PLATFORM_OPERATOR"}]','test','test'),
                   ('INSTALLMENT_CONTRACT_TYPE','旧字典','[{"value": "STOCK_SALE"}]','test','test'),
                   ('PROFIT_ROLE','旧字典','[{"value": "OWNER"}]','test','test'),
                   ('REPORT_NAME','旧字典','[{"value": "inventory-health"}]','test','test'),
                   ('ROUTE_PORTION','旧字典','[{"value": "PRINCIPAL"}]','test','test'),
                   ('ALLOCATION_TYPE','归属动作','[]','test','test'),
                   ('QUALITY_STATUS','旧质量状态','[]','test','test'),('FUND_FLOW_STATUS','旧流水状态','[]','test','test'),
                   ('KEEP_CUSTOM','自定义','[]','test','test')"""))
        conn.execute(text("""UPDATE orders SET form_extra=jsonb_build_object('th_receive_amount',123)
                             WHERE order_no='HS0001'"""))
        conn.execute(text("""UPDATE order_form_fields SET label='换绑凭证', required=true, updated_by='system'
                             WHERE order_type_code='INSTDELIVER' AND field_key='note'"""))
        conn.execute(text("""UPDATE order_form_fields SET field_key='base_amount'
                             WHERE order_type_code='INVREBATE' AND field_key='amount'"""))
        conn.execute(text("""UPDATE order_form_fields SET required_when=json_build_object('field','intermediary_fee','op','filled')
                             WHERE order_type_code='TH' AND field_key='intermediary_type'"""))
        conn.execute(text("""INSERT INTO order_form_fields(order_type_code, field_key, label, created_by, updated_by)
            VALUES ('SYSPOOL','pool_type','旧用途','test','test'),
                   ('SYSGAME','sort_order','排序','test','test'),('SYSORDER','sort_order','排序','test','test'),
                   ('TH','th_receive_amount','旧预收','test','test'),('TH','intermediary_fee','中介费','test','test'),
                   ('INSTDELIVER','delivery_mode','交付方式','test','test'),('INVREBATE','rate','比例','test','test'),
                   ('REBATE','rate','旧比例','test','test'),('INSTRESALE','note','说明','test','test'),
                   ('FUNDLOCK','period','账期','test','test'),
                   ('STUDIOREV','reason','旧冲销','test','test'),('ORDERLINK','split_ratio','旧比例','test','test'),
                   ('FUNDCANCEL','reason','旧取消','test','test'),('FUNDREJECT','reason','旧拒绝','test','test')"""))
        conn.execute(text("""INSERT INTO order_form_fields(order_type_code,field_key,label,is_custom,created_by,updated_by)
            VALUES ('INVDELETE','reason','自定义原因',true,'test','test')"""))
        conn.execute(text("UPDATE option_sets SET options='[]' WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"))
        conn.execute(text("UPDATE alembic_version SET version_num='0023'"))
    failed = _alembic(env, "upgrade", "head")
    assert failed.returncode != 0 and "库存分类" in failed.stderr
    with engine.begin() as conn:
        assert conn.scalar(text("SELECT inventory_type FROM stocks WHERE id=:id"), {"id": stock}) == "PICKUP"
        conn.execute(text("UPDATE stocks SET inventory_type='RECOVERY' WHERE id=:id"), {"id": stock})
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stderr
    assert old.isdisjoint(_column_names(engine, "stocks"))
    with engine.connect() as conn:
        assert conn.execute(text("SELECT status,cost_amount,pending_order_type FROM stocks WHERE id=:id"),
                            {"id": stock}).one() == ("WAITING", 123, None)
        codes = set(conn.scalars(text("SELECT code FROM option_sets")))
        assert conn.execute(text("""SELECT label,required FROM order_form_fields
                                    WHERE order_type_code='INSTDELIVER' AND field_key='note'""")).one() == ("换绑说明", False)
        assert conn.scalar(text("SELECT form_extra->>'th_receive_amount' FROM orders WHERE order_no='HS0001'")) == "123"
        assert conn.scalar(text("""SELECT count(*) FROM order_form_fields WHERE order_type_code='INVREBATE'
                                   AND field_key='amount'""")) == 1
        assert not conn.scalar(text("""SELECT count(*) FROM order_form_fields
            WHERE order_type_code IN ('INSTRESALE','FUNDLOCK','REBATE')
            OR (order_type_code IN ('SYSGAME','SYSORDER') AND field_key='sort_order')
            OR (order_type_code='INVREBATE' AND field_key IN ('rate','base_amount'))
            OR field_key IN ('th_receive_amount','intermediary_fee','delivery_mode')
            OR required_when->>'field'='intermediary_fee'"""))
        assert conn.execute(text("""SELECT sequence_key,current_value FROM document_sequences
                                    WHERE sequence_key IN ('QUALITY_ISSUE','IMPORT','INSTALLMENT','ATTACHMENT')""")).all() == []
        assert conn.scalars(text("SELECT id FROM audit_logs WHERE id BETWEEN 3420 AND 3423 ORDER BY id")).all() == [3421, 3422, 3423]
        assert conn.scalar(text("SELECT action FROM audit_logs WHERE entity_id='historical-map'")) == "IMPORT_MAP"
        assert conn.scalars(text("SELECT options FROM option_sets WHERE code IN ('AUDIT_ACTION','SEQUENCE_KEY')")).all() == [
            [{"value": "KEEP"}], [{"value": "KEEP"}],
        ]
        assert not codes & RETIRED_OPTION_CODES and "KEEP_CUSTOM" in codes
        assert conn.execute(text("""SELECT order_type_code,field_key FROM order_form_fields WHERE
            order_type_code IN ('FUNDCANCEL','FUNDREJECT','STUDIOREV','ORDERLINK','INVDELETE')""")).all() == [("INVDELETE", "reason")]
        assert not conn.scalar(text("SELECT count(*) FROM order_form_fields WHERE order_type_code='SYSPOOL' AND field_key='pool_type'"))
        assert conn.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'")) == accounting_attribute_options()


def _legacy_0024_products(connection, *, orphan=False):
    connection.execute(text("DROP TABLE weibo_product_reads, weibo_products"))
    connection.execute(text("CREATE TABLE weibo_products (goods varchar(18) PRIMARY KEY, team_id integer, cost numeric(18,2))"))
    connection.execute(text("""CREATE TABLE weibo_product_reads (
        goods varchar(18) REFERENCES weibo_products(goods), user_id integer, team_id integer,
        PRIMARY KEY(goods,user_id))"""))
    connection.execute(text("INSERT INTO weibo_products VALUES ('00123', 1, 123.45)"))
    connection.execute(text("INSERT INTO weibo_product_reads VALUES ('00123', 7, :team)"), {"team": 2 if orphan else 1})


def test_0024_governance_repair_is_scoped_and_repeatable(migration_db):
    """同版本补修保持商品和工作室归属，只删除指定内置配置。"""
    from scripts.maintenance.repair_governance_0024 import repair

    engine, _, _ = migration_db
    with engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num='0024'"))
        _legacy_0024_products(conn)
        conn.execute(text("""INSERT INTO order_form_fields(order_type_code,field_key,label,is_custom,created_by,updated_by)
            VALUES ('REBATE','rate','比例',false,'test','test'), ('REBATE','extra','自定义',true,'test','test')"""))
        conn.execute(text("""INSERT INTO option_sets(code,label,options,created_by,updated_by)
                             VALUES ('REPORT_NAME','历史报表','[]','test','test')"""))
        conn.execute(text("INSERT INTO document_sequences(sequence_key,prefix,padding,current_value) VALUES ('IMPORT','I',4,0)"))
        conn.execute(text("""INSERT INTO audit_logs(id,actor,action,entity_type,entity_id,occurred_at)
            VALUES (3420,'test','IMPORT_CORRECTION','cashflow','test','2026-12-05 20:32:56.409875')"""))
        repair(conn)
        first = conn.scalar(text("SELECT row_id FROM weibo_products"))
        repair(conn)
        assert conn.execute(text("""SELECT p.row_id,p.goods,p.cost::text,r.user_id,r.team_id
            FROM weibo_product_reads r JOIN weibo_products p ON p.row_id=r.product_id""")).one() == (
                first, "00123", "123.45", 7, 1)
        assert conn.scalars(text("SELECT field_key FROM order_form_fields WHERE order_type_code='REBATE'")).all() == ["extra"]
        assert not conn.scalar(text("SELECT count(*) FROM document_sequences WHERE sequence_key='IMPORT'"))
        assert not conn.scalar(text("SELECT count(*) FROM option_sets WHERE code='REPORT_NAME'"))
        assert conn.scalar(text("SELECT action FROM audit_logs WHERE id=3420")) == "IMPORT_CORRECTION"
        assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0024"
        conn.execute(text("INSERT INTO weibo_products(goods,team_id,cost) VALUES ('00123',2,100)"))
        conn.execute(text("DELETE FROM weibo_products WHERE team_id=1"))
        assert conn.scalar(text("SELECT count(*) FROM weibo_product_reads")) == 0


@pytest.mark.parametrize("case,reason", [("team", "缺少同工作室商品"), ("counter", "退役计数器"), ("option", "自定义选项")])
def test_0024_governance_repair_conflicts_roll_back(migration_db, case, reason):
    """拒绝跨工作室关联、计数器漂移和自定义选项，回滚已执行的建键和删除。"""
    from scripts.maintenance.repair_governance_0024 import repair

    engine, _, _ = migration_db
    with engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num='0024'"))
        _legacy_0024_products(conn, orphan=case == "team")
        conn.execute(text("""INSERT INTO option_sets(code,label,options,created_by,updated_by)
                             VALUES ('REPORT_NAME','报表',CAST(:options AS json),'test','test')"""),
                     {"options": '[{"value":"other"}]' if case == "option" else '[]'})
        conn.execute(text("INSERT INTO document_sequences(sequence_key,prefix,padding,current_value) VALUES ('IMPORT','I',4,1)"))
    with pytest.raises(RuntimeError, match=reason):
        with engine.begin() as conn:
            repair(conn)
    assert "row_id" not in _column_names(engine, "weibo_products")
    with engine.connect() as conn:
        assert conn.scalar(text("SELECT count(*) FROM option_sets WHERE code='REPORT_NAME'")) == 1


def test_0024_governance_drill_rejects_shared_databases():
    """演练入口拒绝共享库、非本机主机和连接串覆盖参数。"""
    from scripts.maintenance.repair_governance_0024 import drill_url

    base = "postgresql+psycopg://127.0.0.1:5432/"
    name = "heijin_0024_drill_" + "a" * 24
    assert drill_url(base + name).database == name
    for url in (base + "heijin_erp_dev", base + name + "?host=localhost", base.replace("127.0.0.1", "example.org") + name):
        with pytest.raises(RuntimeError):
            drill_url(url)


def test_0024_index_drift_rolls_back(migration_db):
    """同名索引列序异常时终止补修并恢复已删除的订单索引。"""
    from scripts.maintenance.repair_governance_0024 import repair

    engine, _, _ = migration_db
    with engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num='0024'"))
        conn.execute(text("CREATE INDEX ix_orders_account_id ON orders(account_id)"))
        conn.execute(text("CREATE INDEX ix_balance_snapshots_pool_date ON balance_snapshots(snapshot_on,pool_id)"))
    with pytest.raises(RuntimeError, match="ix_balance_snapshots_pool_date 索引定义异常"):
        with engine.begin() as conn:
            repair(conn)
    assert "ix_orders_account_id" in {idx["name"] for idx in inspect(engine).get_indexes("orders")}


@pytest.mark.parametrize("patched", [False, True])
def test_0025_upgrades_original_and_trial_daily_schema(migration_db, patched):
    """原结构和已试装日额都由 0025 重建，重复升级不得改变原流水或金额。"""
    engine, _, env = migration_db
    with engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num='0024'"))
        if not patched:
            for source in ("orders", "installments", "stocks", "order_events"):
                for operation in ("insert", "delete", "update", "truncate"):
                    conn.execute(text(f"DROP TRIGGER report_date_{source}_{operation} ON {source}"))
            conn.execute(text("DROP TABLE order_report_dates"))
        for action in ("insert", "delete", "update", "truncate"):
            conn.execute(text(f"DROP TRIGGER check_{action} ON cashflow"))
            if not patched:
                conn.execute(text(f"DROP TRIGGER daily_{action} ON cashflow"))
        conn.execute(text("DROP TABLE cashflow_check_days"))
        conn.execute(text("DROP INDEX ix_cashflow_studio_special"))
        if not patched:
            for name in ("order_cashflow_totals", "studio_daily_totals"):
                for action in ("insert", "delete", "update", "truncate"):
                    conn.execute(text(f"DROP TRIGGER {name}_{action} ON cashflow"))
                conn.execute(text(f"DROP TABLE {name}"))
            conn.execute(text("DROP INDEX ix_cashflow_report_special"))
        if not patched:
            conn.execute(text("DROP TABLE account_daily_parts"))
            conn.execute(text("DROP INDEX ix_cashflow_day_id"))
            conn.execute(text("CREATE INDEX ix_cashflow_occurred_on ON cashflow(occurred_on)"))
        pool = conn.scalar(text("""INSERT INTO pools(code,name,status,is_default,created_by,updated_by)
                              VALUES ('migration_pool','升级','ACTIVE',false,'t','t') RETURNING id"""))
        conn.execute(text("""INSERT INTO cashflow(flow_no,pool_id,occurred_on,direction,amount,category,created_by,updated_by)
                             VALUES ('upgrade_check',:pool,current_date,'IN',123.45,'OTHER','t','t')"""), {"pool": pool})
        conn.execute(text("""UPDATE cashflow SET ledger_type='STUDIO',source_type='MANUAL',
                          accounting_attribute='SELF_REVENUE' WHERE flow_no='upgrade_check'"""))
        if patched:
            conn.execute(text("UPDATE studio_daily_totals SET amount=0"))
            conn.execute(text("ALTER TABLE studio_daily_totals DROP COLUMN category"))
            conn.execute(text("""CREATE UNIQUE INDEX ux_studio_daily_total
                              ON studio_daily_totals(team_id,pool_id,day,direction) NULLS NOT DISTINCT"""))
            conn.execute(text("UPDATE account_daily_parts SET amount=0"))
    for _ in range(2):
        result = _alembic(env, "upgrade", "head")
        assert result.returncode == 0, result.stderr
        with engine.connect() as conn:
            assert conn.scalar(text("SELECT version_num FROM alembic_version")) == "0025"
            assert conn.scalar(text("SELECT count(*) FROM pg_trigger WHERE tgname LIKE 'report_date_%' "
                                    "AND tgrelid IN ('orders'::regclass,'installments'::regclass,"
                                    "'stocks'::regclass,'order_events'::regclass)")) == 16
            indexes = {idx["name"]: idx["column_names"] for idx in inspect(conn).get_indexes("cashflow")}
            assert indexes["ix_cashflow_day_id"] == ["occurred_on", "id"]
            assert "ix_cashflow_occurred_on" not in indexes
            assert indexes["ix_cashflow_studio_special"] == ["occurred_on", "id"]
            assert conn.scalar(text("SELECT category FROM studio_daily_totals WHERE pool_id=:p"), {"p": pool}) == "OTHER"
            assert indexes["ix_cashflow_report_special"] == ["occurred_on"]
            assert conn.scalar(text("SELECT sum(amount)=123.45 FROM studio_daily_totals WHERE pool_id=:p"), {"p": pool})
            assert conn.scalar(text("SELECT count(*) FROM order_cashflow_totals")) == 0
            assert conn.scalar(text("SELECT count(*) FROM cashflow WHERE flow_no='upgrade_check' AND amount=123.45")) == 1
            assert conn.scalar(text("SELECT sum(amount)=123.45 FROM account_daily_parts WHERE pool_id=:p"), {"p": pool})
            assert conn.scalar(text("SELECT sum(inflow)=123.45 FROM cashflow_check_days WHERE pool_id=:p"), {"p": pool})
