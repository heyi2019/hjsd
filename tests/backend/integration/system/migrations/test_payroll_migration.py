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


def test_payroll_dates_upgrade_preserves_history_and_existing_dates(migration_db):
    """从 0024 缺列状态回填周期末日，重复升级保留显式日期、工资和原快照。"""
    engine, _, env = migration_db
    with engine.begin() as conn:
        conn.execute(text("UPDATE alembic_version SET version_num='0024'"))
        conn.execute(text("ALTER TABLE payroll_items DROP COLUMN recognized_on"))
        conn.execute(text("INSERT INTO teams (id,code,name,is_active) VALUES (1,'salary','宜游轩',true)"))
        conn.execute(text("""INSERT INTO users(id,username,display_name,password_hash,role,owner_scope,
            pool_ids,team_ids,is_active,must_change_password)
            VALUES (9001,'salary_user','核算员工','dummy','ADMIN','ALL','[]','[1]',true,false)"""))
        conn.execute(text("""INSERT INTO payroll_period_policies(team_id,effective_from,start_day,created_by,updated_by)
            VALUES (1,'2027-01-16',1,'test','test')"""))
        conn.execute(text("""INSERT INTO payroll_projects(id,name,kind,active,created_by,updated_by)
            VALUES (-100,'日期验证','BONUS',true,'test','test')"""))
        conn.execute(text("""INSERT INTO payroll_statements(id,team_id,month,user_id,created_by,updated_by,snapshot)
            SELECT -i,1,make_date(2026,i,16),9001,'test','test',
                   json_build_object('period_end',(make_date(2026,i,16)+interval '1 month')::date-1)
            FROM generate_series(7,12) i"""))
        conn.execute(text("""INSERT INTO payroll_items(id,statement_id,project_id,project_name,kind,amount,created_by,updated_by)
            SELECT -i,-i,-100,'日期验证','BONUS',123,'test','test' FROM generate_series(7,12) i"""))
    for attempt in range(2):
        upgraded = _alembic(env, "upgrade", "head")
        assert upgraded.returncode == 0, upgraded.stderr
        with engine.begin() as conn:
            days = conn.scalars(text("""SELECT recognized_on::text FROM payroll_items
                WHERE project_id=-100 AND amount=123 ORDER BY id DESC""")).all()
            assert days == ["2026-08-15", "2026-09-15", "2026-10-15", "2026-11-15",
                            "2026-12-06" if attempt else "2026-12-15", "2026-12-31"]
            assert conn.scalar(text("SELECT snapshot->>'period_end' FROM payroll_statements WHERE id=-12")) == "2027-01-15"
            assert conn.scalar(text("""SELECT count(*) FROM payroll_period_policies WHERE team_id=1
                AND effective_from='2027-01-01' AND start_day=1""")) == 1
            if not attempt:
                conn.execute(text("UPDATE payroll_items SET recognized_on='2026-12-06' WHERE id=-11"))
                conn.execute(text("UPDATE alembic_version SET version_num='0024'"))
