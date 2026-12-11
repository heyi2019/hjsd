"""MIGRATE-01 T01 / SYS-01-01：单一基线迁移 — 可重复执行、不覆盖旧库、Up/Down 闭环。

SQLite 已于 2026-11 整体下线，本文件全部迁移测试改为在 **PostgreSQL** 上验证：
每次用例向同一 PG 实例申请一个独立的临时库（probe），跑 `alembic upgrade head`，
用 PG 内省断言 schema / 种子数据，teardown 时 `DROP DATABASE ... WITH (FORCE)` 归还。
不触碰 dev / test / release / 生产任何既有库。
"""

from __future__ import annotations

from migration_support import BACKEND_DIR, _alembic

import json







import pytest

from sqlalchemy import select, text



pytestmark = pytest.mark.db


EXPECTED_HEAD = "0014"

EXPECTED_TABLES = {
    "pools",
    "order_type_defs",
    "document_sequences",
    "audit_logs",
    "idempotency_records",
    "alembic_version",
}

def test_custom_roles_migration_preserves_existing_users(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("DROP TABLE custom_roles"))
        connection.execute(text("ALTER TABLE users DROP CONSTRAINT ck_users_role_valid"))
        connection.execute(text("ALTER TABLE users ADD CONSTRAINT ck_users_role_valid CHECK (role IN ('ADMIN','OPERATOR','FINANCE','AUDITOR','VIEWER','EMPLOYEE'))"))
        connection.execute(text("INSERT INTO users (username, display_name, password_hash, role, owner_scope, pool_ids, team_ids, is_active, must_change_password) VALUES ('migration-role-user', '旧用户', 'hash', 'VIEWER', 'SELF', '[]', '[]', true, false)"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0011'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT role FROM users WHERE username='migration-role-user'")) == "VIEWER"
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == EXPECTED_HEAD
        assert connection.scalar(text("SELECT count(*) FROM custom_roles")) == 0
        assert connection.scalar(text("SELECT is_nullable FROM information_schema.columns WHERE table_name='custom_roles' AND column_name='is_active'")) == "NO"

def test_custom_roles_migration_preserves_existing_role_when_adding_status(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO custom_roles (code, name, permissions) VALUES ('CUSTOM_EXISTING', '既有角色', '[\"customer.read\"]')"))
        connection.execute(text("ALTER TABLE custom_roles DROP COLUMN is_active"))
        connection.execute(text("ALTER TABLE custom_roles DROP COLUMN is_deleted"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0011'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        row = connection.execute(text("SELECT name, permissions, is_active, is_deleted FROM custom_roles WHERE code='CUSTOM_EXISTING'")).one()
        assert tuple(row) == ("既有角色", ["customer.read"], True, False)


def test_wechat_migration_preserves_configured_role_permissions(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO custom_roles (code, name, permissions) VALUES ('CUSTOM_WECHAT_TEST', '自定义角色', '[\"customer.read\"]'), ('OPERATOR', '运营', '[]')"))
        connection.execute(text("UPDATE alembic_version SET version_num = '0013'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        roles = dict(connection.execute(text("SELECT code, permissions FROM custom_roles WHERE code IN ('CUSTOM_WECHAT_TEST', 'OPERATOR')")).all())
    assert roles == {"CUSTOM_WECHAT_TEST": ["customer.read"], "OPERATOR": []}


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


def test_pool_status_labels_upgrade_preserves_values_and_metadata(migration_db):
    engine, _target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("UPDATE option_sets SET options = CAST(:options AS JSON) WHERE code = 'POOL_STATUS'"),
                           {"options": json.dumps([{"value": "ACTIVE", "label": "进行中"},
                                                   {"value": "DISABLED", "label": "已停用"}], ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num = '0010'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        options = connection.scalar(text("SELECT options FROM option_sets WHERE code = 'POOL_STATUS'"))
        assert options == [{"value": "ACTIVE", "label": "启用"}, {"value": "DISABLED", "label": "停用"}]
