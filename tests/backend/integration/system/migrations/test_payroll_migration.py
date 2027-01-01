"""PAYROLL-03 工资迁移在旧库建立新表并保留原有业务配置。"""
import pytest
from sqlalchemy import inspect, text
from migration_support import _alembic

pytestmark = pytest.mark.db


def test_payroll_migration_creates_tables_without_reseeding(migration_db):
    engine, _, env = migration_db
    with engine.begin() as connection:
        original_count = connection.scalar(text("SELECT count(*) FROM option_sets"))
        for name in ("payroll_payments", "payroll_order_locks", "payroll_items",
                     "payroll_statements", "payroll_projects", "payroll_settings"):
            connection.execute(text(f"DROP TABLE {name}"))
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    assert not inspect(engine).has_table("payroll_adjustments")
    assert {"payroll_statements", "payroll_items", "payroll_order_locks", "payroll_payments"} <= set(inspect(engine).get_table_names())
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM option_sets")) == original_count


def test_deduction_migration_preserves_existing_payments(migration_db):
    engine, _, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE payroll_payments DROP COLUMN deduction_cashflow_id"))
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    columns = {column["name"] for column in inspect(engine).get_columns("payroll_payments")}
    assert "deduction_cashflow_id" in columns


def test_period_migration_uses_current_start_day(migration_db):
    engine, _, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE payroll_period_policies"))
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
        connection.execute(text("UPDATE option_sets SET options='[{\"value\":\"start_day\",\"label\":\"12\"}]' WHERE code='BUSINESS_PERIOD'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT start_day FROM payroll_period_policies")) == 12
