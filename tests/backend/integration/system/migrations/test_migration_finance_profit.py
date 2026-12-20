"""MIGRATE-01 T01 / SYS-01-01：单一基线迁移 — 可重复执行、不覆盖旧库、Up/Down 闭环。

SQLite 已于 2026-11 整体下线，本文件全部迁移测试改为在 **PostgreSQL** 上验证：
每次用例向同一 PG 实例申请一个独立的临时库（probe），跑 `alembic upgrade head`，
用 PG 内省断言 schema / 种子数据，teardown 时 `DROP DATABASE ... WITH (FORCE)` 归还。
不触碰 dev / test / release / 生产任何既有库。
"""

from __future__ import annotations

from migration_support import _alembic, _column_names

import json







import pytest

from sqlalchemy import inspect, text



pytestmark = pytest.mark.db


EXPECTED_HEAD = "0019"

EXPECTED_TABLES = {
    "pools",
    "order_type_defs",
    "document_sequences",
    "audit_logs",
    "idempotency_records",
    "alembic_version",
}


def test_deposit_customer_upgrade_preserves_existing_deposit(migration_db):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.domain.users import User
    from app.finance.deposits.writes import create_deposit
    from app.settings.field_definitions.pools import create_pool

    engine, _target, env = migration_db
    with Session(engine) as session:
        session.add(User(username="pytest", display_name="测试员工", password_hash="test", role="ADMIN", owner_scope="ALL", is_active=True))
        session.flush()
        pool = create_pool(session, name="押金迁移测试账户", actor="pytest")
        deposit = create_deposit(session, pool_id=pool.id, amount="123.45", paid_on=date(2026, 10, 17), actor="pytest")
        deposit_id = deposit.id
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE deposits DROP COLUMN customer_id"))
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    upgraded = _alembic(env, "upgrade", "head")
    assert upgraded.returncode == 0, upgraded.stdout + upgraded.stderr
    with engine.connect() as connection:
        row = connection.execute(text("SELECT paid_amount, customer_id FROM deposits WHERE id=:id"), {"id": deposit_id}).one()
        assert str(row.paid_amount) == "123.45" and row.customer_id is None
        assert "ix_deposits_customer_id" in {index["name"] for index in inspect(connection).get_indexes("deposits")}


def _legacy_calibration(connection, *, first_time="08:00", system_balance=900):
    from datetime import date, datetime
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation

    day = date(2026, 12, 1)
    pool = connection.scalar(Pool.__table__.insert().values(
        code="calibration_test", name="实盘账户"
    ).returning(Pool.id))
    receipt = Cashflow.__table__.insert().values(pool_id=pool, occurred_on=day, direction="IN")
    first = connection.scalar(receipt.values(
        flow_no="SR00001", amount=900, created_at=datetime.fromisoformat(f"{day} {first_time}")
    ).returning(Cashflow.id))
    connection.execute(receipt.values(
        flow_no="SR00002", amount=20, created_at=datetime(2026, 12, 1, 14)
    ))
    record = connection.scalar(Reconciliation.__table__.insert().values(
        pool_id=pool, reconciled_on=day, account_label="实盘账户", adjust_balance=True,
        status="RESOLVED", system_balance=system_balance, statement_balance=1000,
        difference=1000 - system_balance, created_at=datetime(2026, 12, 1, 9),
    ).returning(Reconciliation.id))
    connection.execute(BalanceSnapshot.__table__.insert().values(
        pool_id=pool, snapshot_on=day, balance=system_balance, reconciliation_id=record,
    ))
    connection.execute(text("ALTER TABLE reconciliations DROP COLUMN calibration_flow_ids"))
    return pool, first


def test_legacy_calibration_requires_replay_and_preserves_later_receipts(migration_db):
    """旧 0017 不得静默跳过补列。重放只覆盖实盘前的流水，保留原差异与快照。"""
    from datetime import date
    from app.finance.overview.balances import account_totals_query

    engine, _, env = migration_db
    with engine.begin() as connection:
        pool, first = _legacy_calibration(connection)
    skipped = _alembic(env, "upgrade", "head")
    assert skipped.returncode != 0 and "calibration_flow_ids" in skipped.stderr
    for _ in range(2):
        with engine.begin() as connection:
            connection.execute(text("UPDATE alembic_version SET version_num = '0016'"))
        result = _alembic(env, "upgrade", "head")
        assert result.returncode == 0, result.stderr
        with engine.connect() as connection:
            row = connection.execute(account_totals_query([pool], as_of=date(2026, 12, 1))).one()
            assert row.income - row.expense + row.adjustment == 1020
            assert connection.execute(text("""
                SELECT calibration_flow_ids, difference, balance
                FROM reconciliations r JOIN balance_snapshots b ON b.reconciliation_id = r.id
            """)).one() == ([first], 100, 900)


@pytest.mark.parametrize(("first_time", "system_balance"), [("09:00", 900), ("08:00", 850)])
def test_legacy_calibration_aborts_on_uncertain_snapshot(migration_db, first_time, system_balance):
    """同秒先后不明或无法对平旧系统余额时，停止并回滚整个升级。"""
    engine, _, env = migration_db
    with engine.begin() as connection:
        _legacy_calibration(connection, first_time=first_time, system_balance=system_balance)
        connection.execute(text("UPDATE alembic_version SET version_num = '0016'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0 and "校准" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0016"
        assert "calibration_flow_ids" not in _column_names(engine, "reconciliations")
        assert connection.scalar(text("SELECT system_balance FROM reconciliations")) == system_balance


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
                                     statement_balance=Decimal("0.30"), actor="pytest", reason="差额")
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
                                     statement_balance="0.30", actor="pytest", reason="差额")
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
        account = create_account(session, game_account="legacy-migration-test", game_type=game.name, game_password="fixture-password",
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
        stock = connection.execute(text("SELECT game_type, channel_region, wallet_realname, game_password FROM stocks WHERE id=:id"), {"id": account_id}).one()
        assert tuple(stock) == ("game_01", "channel_01", "N", "fixture-password")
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
    from app.business.orders.importing.writes.cashflows import import_cashflows
    from app.business.orders.importing.parsing.parser import ImportRow, ImportTable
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


def test_removed_external_funding_constraint_rejects_new_values(migration_db):
    from sqlalchemy.exc import IntegrityError
    from sqlalchemy.orm import Session
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.pools import create_pool
    from datetime import date

    engine, _, _ = migration_db
    with Session(engine) as session:
        pool = create_pool(session, name="核算属性迁移账户", actor="pytest")
        session.flush()
        session.add(Cashflow(flow_no="SR99999", pool_id=pool.id, occurred_on=date(2026, 1, 1),
                             direction="IN", ledger_type="BUSINESS", accounting_attribute="EXTERNAL_FUNDING",
                             category="OTHER", amount="10.00", source_type="MANUAL", created_by="pytest", updated_by="pytest"))
        with pytest.raises(IntegrityError):
            session.flush()


def test_external_funding_migration_stops_before_changing_historical_flows(migration_db):
    from sqlalchemy.orm import Session
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.pools import create_pool
    from datetime import date

    engine, _, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cashflow DROP CONSTRAINT ck_cashflow_cashflow_accounting_attribute_valid"))
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    with Session(engine) as session:
        pool = create_pool(session, name="旧核算属性账户", actor="pytest")
        session.flush()
        session.add(Cashflow(flow_no="SR99999", pool_id=pool.id, occurred_on=date(2026, 1, 1),
                             direction="IN", ledger_type="BUSINESS", accounting_attribute="EXTERNAL_FUNDING",
                             category="OTHER", amount="10.00", source_type="MANUAL", created_by="pytest", updated_by="pytest"))
        session.commit()
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0
    assert "EXTERNAL_FUNDING" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM cashflow WHERE accounting_attribute='EXTERNAL_FUNDING'")) == 1
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0010"


def test_external_funding_migration_removes_only_retired_builtin_option(migration_db):
    engine, _, env = migration_db
    with engine.begin() as connection:
        original = connection.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"))
        assert original is not None
        changed = [*original, {"value": "EXTERNAL_FUNDING", "label": "外部资金"}]
        connection.execute(text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"), {"options": json.dumps(changed, ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        options = connection.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"))
        assert options == original


@pytest.mark.parametrize("attribute", ["SERVICE_REVENUE"])
def test_retired_attribute_migration_preserves_historical_flow(migration_db, attribute):
    from datetime import date
    from sqlalchemy.orm import Session
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.pools import create_pool

    engine, _, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cashflow DROP CONSTRAINT ck_cashflow_cashflow_accounting_attribute_valid"))
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    with Session(engine) as session:
        pool = create_pool(session, name="旧属性迁移测试账户", actor="pytest")
        session.flush()
        session.add(Cashflow(flow_no="SR99999", pool_id=pool.id, occurred_on=date(2026, 1, 1),
            direction="IN", ledger_type="BUSINESS", accounting_attribute=attribute, category="OTHER",
            amount="10.00", source_type="MANUAL", created_by="pytest", updated_by="pytest"))
        session.commit()
    result = _alembic(env, "upgrade", "head")
    assert result.returncode != 0
    assert attribute in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT count(*) FROM cashflow WHERE accounting_attribute=:attribute"), {"attribute": attribute}) == 1
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0010"


def test_retired_attribute_migration_preserves_other_options(migration_db):
    engine, _, env = migration_db
    with engine.begin() as connection:
        original = connection.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"))
        remaining = [item for item in original if item.get("value") != "SERVICE_REVENUE"]
        old = remaining + [{"value": "SERVICE_REVENUE", "label": "增值服务费收入"}]
        connection.execute(text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"), {"options": json.dumps(old, ensure_ascii=False)})
        connection.execute(text("UPDATE alembic_version SET version_num='0010'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'")) == remaining


def test_legacy_0021_transition_preserves_custom_pool_order(migration_db):
    import os
    import subprocess
    import sys
    from pathlib import Path
    from migration_support import BACKEND_DIR

    script = Path(BACKEND_DIR) / "scripts" / "maintenance" / "transition_unreleased_0021.py"
    assert script.exists(), "缺少旧开发库向合并版 0011 的安全过渡程序"
    engine, target, env = migration_db
    from sqlalchemy.orm import Session
    from datetime import date
    from app.finance.cashflow.writes.create import create_cashflow
    from app.settings.field_definitions.pools import create_pool
    with Session(engine) as session:
        pool = create_pool(session, name="保留排序", actor="pytest").id
        flow = create_cashflow(session, pool_id=pool, occurred_on=date(2026, 1, 2),
                               direction="IN", category="OTHER", amount="23.45", actor="pytest")
        flow_no = flow.flow_no
        session.commit()
    with engine.begin() as connection:
        connection.execute(text("UPDATE alembic_version SET version_num='0021'"))
        connection.execute(text("UPDATE pools SET sort_order=999 WHERE id=:id"), {"id": pool})
        options = connection.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"))
        options.append({"value": "SERVICE_REVENUE", "label": "增值服务费收入"})
        connection.execute(text("UPDATE option_sets SET options=CAST(:options AS json) WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"), {"options": json.dumps(options, ensure_ascii=False)})
    result = subprocess.run([sys.executable, str(script), "--apply"], cwd=BACKEND_DIR,
                            env={**os.environ, **env, "ERP_LEGACY_BRIDGE_URL": target}, capture_output=True, text=True)
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0011"
        assert connection.scalar(text("SELECT sort_order FROM pools WHERE id=:id"), {"id": pool}) == 999
        flow = connection.execute(text("SELECT amount, direction, occurred_on FROM cashflow WHERE flow_no=:number"), {"number": flow_no}).one()
        assert str(flow.amount) == "23.45" and flow.direction == "IN" and flow.occurred_on == date(2026, 1, 2)
        options = connection.scalar(text("SELECT options FROM option_sets WHERE code='FUND_FLOW_ACCOUNTING_ATTRIBUTE'"))
        assert all(option.get("value") != "SERVICE_REVENUE" for option in options)


def test_legacy_0021_transition_aborts_with_service_revenue(migration_db):
    import os
    import subprocess
    import sys
    from datetime import date
    from pathlib import Path
    from sqlalchemy.orm import Session
    from migration_support import BACKEND_DIR
    from app.domain.trade_models.cashflow import Cashflow
    from app.settings.field_definitions.pools import create_pool

    script = Path(BACKEND_DIR) / "scripts" / "maintenance" / "transition_unreleased_0021.py"
    assert script.exists(), "缺少旧开发库安全过渡程序"
    engine, target, env = migration_db
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE cashflow DROP CONSTRAINT ck_cashflow_cashflow_accounting_attribute_valid"))
        connection.execute(text("UPDATE alembic_version SET version_num='0021'"))
    with Session(engine) as session:
        pool = create_pool(session, name="旧流水", actor="pytest")
        session.add(Cashflow(flow_no="SR99999", pool_id=pool.id, occurred_on=date(2026, 1, 1),
                             direction="IN", ledger_type="BUSINESS", accounting_attribute="SERVICE_REVENUE",
                             category="OTHER", amount="10", source_type="MANUAL", created_by="pytest", updated_by="pytest"))
        session.commit()
    result = subprocess.run([sys.executable, str(script), "--apply"], cwd=BACKEND_DIR,
                            env={**os.environ, **env, "ERP_LEGACY_BRIDGE_URL": target}, capture_output=True, text=True)
    assert result.returncode != 0
    assert "SERVICE_REVENUE" in result.stderr
    with engine.connect() as connection:
        assert connection.scalar(text("SELECT version_num FROM alembic_version")) == "0021"
        assert connection.scalar(text("SELECT count(*) FROM cashflow WHERE accounting_attribute='SERVICE_REVENUE'")) == 1


def test_upgrade_0018_preserves_shared_profit_rule_periods(migration_db):
    """已有分润有效期、编号与盈利亏损公司比例在方向拆分前原样保留。"""
    engine, _, env = migration_db
    fields = "id, rule_type, starts_on, ends_on, profit_rate, loss_rate"
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE profit_allocation_rules DROP COLUMN IF EXISTS direction CASCADE"))
        connection.execute(text("UPDATE profit_allocation_rules SET loss_rate=67.25 WHERE loss_rate IS NOT NULL"))
        before = connection.execute(text(f"SELECT {fields} FROM profit_allocation_rules ORDER BY id")).all()
        assert len(before) == 2
        connection.execute(text("UPDATE alembic_version SET version_num='0017'"))
    result = _alembic(env, "upgrade", "head")
    assert result.returncode == 0, result.stdout + result.stderr
    with engine.connect() as connection:
        assert connection.execute(text(f"SELECT {fields} FROM profit_allocation_rules ORDER BY id")).all() == before
        assert set(connection.scalars(text("SELECT direction FROM profit_allocation_rules"))) == {"BOTH"}
