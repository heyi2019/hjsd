"""REVERSAL-02 资金流水并发操作保持一致，禁止新增冲销。"""

from integration.shared.deposit_test_data import deposit_counterparty
from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
from datetime import date
from threading import Event
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event, inspect, select
from sqlalchemy.orm import sessionmaker

from app.core.errors import AppError, Validation
from app.domain.foundation import Pool
from app.domain.trade_models.cashflow import Cashflow
from app.domain.users import User
from app.finance.deposits.writes import create_deposit
from app.finance.cashflow.writes.create import create_cashflow
from app.finance.cashflow.writes.studio import delete_cashflow, update_cashflow
from app.finance.cashflow.cashflow_schemas import StudioCashflowDeleteExpected
from app.settings.field_definitions.seeds import seed_foundation
from app.business.orders.creation.create import create_order
from app.business.inventory.account_create import create_account

pytestmark = pytest.mark.db




def test_person_allocation_waits_for_pending_order_cashflow(v1_engine, concurrency_schema_template):
    from decimal import Decimal
    from app.business.orders.event_processing.events import post_event
    from app.business.profit_allocation.write import set_allocations
    from app.business.profit_allocation.view import get_allocations_view

    database = f"heijin_allocation_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 10, 17)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            user = User(username="pytest", display_name="测试", password_hash="unused")
            session.add(user)
            session.flush()
            account = create_account(session, game_account="allocation-race", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            post_event(session, order.id, event_type="BUY", amount="1000", occurred_on=day, actor="pytest", pool_id=pool.id)
            post_event(session, order.id, event_type="SELL", amount="1500", occurred_on=day, actor="pytest", pool_id=pool.id)
            order_id, pool_id, user_id = order.id, pool.id, user.id
            session.commit()

        reached = Event()
        def allocate():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "from orders" in statement.lower() and "for update" in statement.lower():
                        reached.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                set_allocations(session, order_id, items=[{"user_id": user_id, "role": "OWNER", "allocation_rate": "10"}], actor="pytest")
                session.commit()

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            create_cashflow(first, pool_id=pool_id, occurred_on=day, direction="OUT", category="OTHER",
                            amount="100", order_id=order_id, actor="pytest")
            future = executor.submit(allocate)
            try:
                assert reached.wait(10), "分润保存没有尝试锁定订单"
                with pytest.raises(FutureTimeout):
                    future.result(timeout=0.3)
            finally:
                first.commit()
            future.result(timeout=10)
        with factory() as session:
            view = get_allocations_view(session, order_id)
            assert view["order_profit"] == Decimal("400.00")
            assert sum(Decimal(row["allocation_amount"]) for row in view["items"]) == Decimal("400.00")
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()


def test_rule_backfill_skips_locked_order_and_sale_matches_afterwards(v1_engine, concurrency_schema_template):
    from decimal import Decimal
    from sqlalchemy import text
    from app.business.orders.event_processing.events import post_event
    from app.business.profit_allocation.rules.save import save_rule
    from app.business.profit_allocation.rules.matching import assign_sale_rule, list_rules
    from app.domain.trade_models.order import Order

    database = f"heijin_profit_rule_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            rule = next(item for item in list_rules(session) if item.rule_type == "profit_allocation_rule_02")
            save_rule(session, rule_id=rule.id, rule_type="profit_allocation_rule_02", starts_on=date(2026, 10, 1),
                      ends_on=date(2026, 10, 31), profit_rate=Decimal("40"), loss_rate=Decimal("50"), actor="pytest")
            account = create_account(session, game_account="rule-gap-race", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
            session.add(User(username="pytest", display_name="测试", password_hash="unused", role="ADMIN"))
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 17), account_id=account.id, actor="pytest")
            post_event(session, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 17), actor="pytest")
            post_event(session, order.id, pool_id=1, event_type="SELL", amount="160", occurred_on=date(2026, 11, 2), actor="pytest")
            order_id = order.id
            session.commit()

        with factory() as first, factory() as second:
            locked = first.scalar(select(Order).where(Order.id == order_id).with_for_update())
            second.execute(text("SET LOCAL lock_timeout = '2s'"))
            new_rule = save_rule(second, rule_type="profit_allocation_rule_02", starts_on=date(2026, 11, 1), ends_on=None,
                                 profit_rate=Decimal("25"), loss_rate=Decimal("50"), actor="pytest")
            rule_id = new_rule.id
            second.commit()
            assert locked.profit_rule_id is None
            assign_sale_rule(first, locked, date(2026, 11, 2))
            first.commit()
        with factory() as session:
            assert session.get(Order, order_id).profit_rule_id == rule_id
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()


def test_concurrency_template_creates_independent_databases(v1_engine, concurrency_schema_template):
    """复制后的测试库包含完整结构，提交数据不会流入其他测试库或模板。"""
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    databases = [f"heijin_cashflow_probe_test_{uuid4().hex}" for _ in range(3)]
    created = []
    engines = []
    try:
        for database in databases[:2]:
            with admin.connect() as connection:
                connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
            created.append(database)
            engines.append(create_engine(v1_engine.url.set(database=database)))

        assert inspect(engines[0]).has_table("users")
        assert inspect(engines[1]).has_table("users")
        factory = sessionmaker(bind=engines[0])
        with factory() as session:
            session.add(User(username="isolation-probe", display_name="测试", password_hash="unused"))
            session.commit()
        factory = sessionmaker(bind=engines[1])
        with factory() as session:
            assert session.scalar(select(User).where(User.username == "isolation-probe")) is None

        # 一份库写入后再次从模板复制，不能继承先前测试的数据。
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{databases[2]}" TEMPLATE "{concurrency_schema_template}"')
        created.append(databases[2])
        engines.append(create_engine(v1_engine.url.set(database=databases[2])))
        factory = sessionmaker(bind=engines[2])
        with factory() as session:
            assert session.scalar(select(User).where(User.username == "isolation-probe")) is None
    finally:
        for engine in engines:
            engine.dispose()
        try:
            with admin.connect() as connection:
                for database in reversed(created):
                    connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        finally:
            admin.dispose()


















@pytest.mark.parametrize("action", ["edit", "delete"])
def test_concurrent_actions_cannot_change_reversed_flow(v1_engine, concurrency_schema_template, action):
    database = f"heijin_cashflow_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            flow = create_cashflow(session, pool_id=pool.id, occurred_on=date(2026, 11, 1),
                                   ledger_type="STUDIO", direction="OUT", category="房租", amount="100", actor="pytest")
            flow_id, flow_no, pool_id = flow.id, flow.flow_no, pool.id
            expected = StudioCashflowDeleteExpected.model_validate(flow, from_attributes=True)
            session.commit()

        waiting = Event()
        release = Event()

        def competing_action():
            with factory() as session:
                connection = session.connection()

                def before(_conn, _cursor, statement, _parameters, _context, _executemany):
                    if "for update" in statement.lower() and "cashflow" in statement.lower():
                        waiting.set()

                def after(_conn, _cursor, statement, _parameters, _context, _executemany):
                    sql = statement.lower()
                    if "where cashflow.source_type =" in sql:
                        waiting.set()
                        release.wait(10)

                event.listen(connection, "before_cursor_execute", before)
                event.listen(connection, "after_cursor_execute", after)
                try:
                    if action == "edit":
                        update_cashflow(session, flow_id, pool_id=pool_id, occurred_on=date(2026, 11, 1),
                                        direction="OUT", category="房租", amount="200", actor="pytest")
                    else:
                        delete_cashflow(session, flow_id, expected=expected, actor="pytest")
                    session.commit()
                    return "accepted"
                except AppError:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            delete_cashflow(first, flow_id, expected=expected, actor="pytest")
            future = executor.submit(competing_action)
            assert waiting.wait(10), "并发请求未到达流水校验"
            first.commit()
            release.set()
            assert future.result(timeout=10) == "rejected"

        with factory() as session:
            original = session.get(Cashflow, flow_id)
            reversals = session.scalars(select(Cashflow).where(
                Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow_no,
            )).all()
            assert original is not None and original.amount == 100
            assert original.deleted_at is not None
            assert not reversals
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()










def test_pool_disable_and_order_cashflow_edit_do_not_deadlock(v1_engine, concurrency_schema_template):
    from app.business.orders.editing.editor import edit_execution_detail
    from app.business.orders.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser
    from app.settings.field_definitions.pools import set_pool_status

    database = f"heijin_pool_edit_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            account = create_account(session, game_account="pool-edit-race", business_mode="SELF",
                                     inventory_type="RECOVERY", actor="pytest")
            session.add(User(username="pytest", display_name="测试", password_hash="unused", role="ADMIN"))
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            flow = create_cashflow(session, pool_id=pool.id, occurred_on=day, direction="OUT", category="OTHER",
                                   amount="10", order_id=order.id, actor="pytest")
            pool_id, order_id, flow_no = pool.id, order.id, flow.flow_no
            session.commit()

        row_locked, resume_edit, disable_started, disable_locked = Event(), Event(), Event(), Event()

        def edit():
            with factory() as session:
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from pools" in sql and "for no key update" in sql:
                        row_locked.set()
                        assert resume_edit.wait(10)
                event.listen(session.connection(), "after_cursor_execute", after)
                user = CurrentUser.build(id=1, username="pytest", roles=("ADMIN",), owner_scope="ALL")
                payload = ExecutionEditRequest.model_validate({"events": [], "cashflows": [{
                    "flow_no": flow_no, "pool_id": pool_id, "note": "并发更正", "expected": {"pool_id": pool_id, "note": ""},
                }]})
                edit_execution_detail(session, order_id, payload, user)
                session.commit()

        def disable():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock" in statement.lower():
                        disable_started.set()
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock" in statement.lower():
                        disable_locked.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                event.listen(session.connection(), "after_cursor_execute", after)
                set_pool_status(session, pool_id, "DISABLED", actor="pytest")
                session.commit()

        with ThreadPoolExecutor(max_workers=2) as executor:
            edit_future = executor.submit(edit)
            try:
                assert row_locked.wait(10), "订单编辑未到达资金账户锁"
                disable_future = executor.submit(disable)
                assert disable_started.wait(10), "停用操作未到达状态锁"
                disable_locked.wait(0.5)
            finally:
                resume_edit.set()
            edit_future.result(timeout=10)
            disable_future.result(timeout=10)

        with factory() as session:
            assert session.get(Pool, pool_id).status == "DISABLED"
            assert session.scalar(select(Cashflow).where(Cashflow.flow_no == flow_no)).note == "并发更正"
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()










@pytest.mark.parametrize("kind", ["manual", "deposit", "internal"])
def test_order_write_and_pool_disable_keep_consistent_lock_order(v1_engine, concurrency_schema_template, kind):
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import assert_pool_usable, set_pool_status

    database = f"heijin_order_pool_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=5)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest")
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            order_id, pool_id = order.id, pool.id
            session.commit()

        order_locked, resume_order = Event(), Event()
        writer_started, writer_has_pool, disable_started = Event(), Event(), Event()

        def edit_order():
            with factory() as session:
                session.get(Order, order_id, with_for_update=True)
                order_locked.set()
                assert resume_order.wait(10)
                try:
                    assert_pool_usable(session, pool_id)
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        def write():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    # 押金只引用订单，使用 FOR SHARE，手工流水登记使用 FOR UPDATE。
                    order_lock = "from orders" in sql and ("for update" in sql or "for share" in sql)
                    if "pg_advisory_xact_lock_shared" in sql or order_lock:
                        writer_started.set()
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock_shared" in statement.lower():
                        writer_has_pool.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                event.listen(session.connection(), "after_cursor_execute", after)
                try:
                    if kind in ("manual", "internal"):
                        # 手工接口带当前用户，内部服务调用保留原有无用户场景。
                        user = CurrentUser(id=1, username="pytest", pool_ids=frozenset({pool_id}), owner_scope="ALL")
                        create_cashflow(session, pool_id=pool_id, order_id=order_id, amount="10", occurred_on=day,
                                        direction="OUT", category="OTHER", actor="pytest",
                                        user=user if kind == "manual" else None)
                    else:
                        create_deposit(session, counterparty_id=deposit_counterparty(session), pool_id=pool_id, source_order_id=order_id, amount="10", paid_on=day, actor="pytest")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        def disable():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock(" in statement.lower():
                        disable_started.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                set_pool_status(session, pool_id, "DISABLED", actor="pytest")
                session.commit()

        with ThreadPoolExecutor(max_workers=3) as executor:
            edit_future = executor.submit(edit_order)
            try:
                assert order_locked.wait(10), "订单编辑未取得订单锁"
                write_future = executor.submit(write)
                assert writer_started.wait(10), "关联流水登记未开始加锁"
                pool_locked = writer_has_pool.wait(0.5)
                if kind != "internal":
                    assert not pool_locked, "订单锁等待期间不应先占用资金账户锁"
                disable_future = executor.submit(disable)
                assert disable_started.wait(10), "账户停用未开始加锁"
                try:
                    disable_future.result(timeout=0.5)
                except FutureTimeout:
                    pass
            finally:
                resume_order.set()
            edit_future.result(timeout=10)
            write_future.result(timeout=10)
            disable_future.result(timeout=10)

        with factory() as session:
            assert session.get(Pool, pool_id).status == "DISABLED"
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()




def test_finance_overview_reads_one_snapshot_during_concurrent_update(v1_engine, concurrency_schema_template):
    """库存和流水同时提交时，汇总不得混用新旧两次提交的数据。"""
    import time
    from decimal import Decimal
    from sqlalchemy import text
    from app.business.orders.event_processing.events import post_event
    from app.core.security import DEV_USERS
    from app.finance.overview.finance_overview import finance_overview_summary

    database = f"heijin_overview_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            pool = session.scalar(select(Pool).order_by(Pool.id))
            stock = create_account(session, game_account="overview-race", actor="pytest", business_mode="SELF", inventory_type="RECOVERY")
            day = date(2026, 10, 4)
            session.add(User(username="pytest", display_name="测试", password_hash="unused", role="ADMIN"))
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, account_id=stock.id, actor="pytest")
            create_cashflow(session, pool_id=pool.id, occurred_on=day, direction="IN", category="OTHER", amount="300", actor="pytest")
            post_event(session, order.id, event_type="BUY", amount="300", occurred_on=day, actor="pytest", pool_id=pool.id)
            stock_id, pool_id = stock.id, pool.id
            session.commit()

        started = Event()
        def pause_summary(_conn, _cursor, statement, parameters, _context, _many):
            projection = "SELECT pool_flows.pool_id AS id,"
            if projection in statement:
                statement = statement.replace(
                    projection, "SELECT (SELECT pool_flows.pool_id FROM pg_sleep(1.5)) AS id,", 1,
                )
                started.set()
            return statement, parameters
        event.listen(engine, "before_cursor_execute", pause_summary, retval=True)
        def read_summary():
            with factory() as session:
                return finance_overview_summary(session, user=DEV_USERS["admin"])
        with ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(read_summary)
            assert started.wait(5)
            deadline = time.monotonic() + 5
            with engine.connect() as observer:
                while not observer.scalar(text("SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'PgSleep'")):
                    assert time.monotonic() < deadline, "汇总查询未进入暂停状态"
                    time.sleep(0.02)
            with factory() as writer:
                from app.domain.trade_models.account import Account
                writer.get(Account, stock_id).status = "SOLD"
                create_cashflow(writer, pool_id=pool_id, occurred_on=date(2026, 10, 4), direction="IN", category="OPERATING", amount=Decimal("100.00"), actor="pytest")
                writer.commit()
            result = future.result(timeout=5)
        assert (result["available"], result["in_transit_cost"], result["total_funds"]) == (Decimal("0.00"), Decimal("300.00"), Decimal("300.00"))
        event.remove(engine, "before_cursor_execute", pause_summary)
        with factory() as session:
            updated = finance_overview_summary(session, user=DEV_USERS["admin"])
        assert (updated["available"], updated["in_transit_cost"], updated["total_funds"]) == (Decimal("100.00"), Decimal("0.00"), Decimal("100.00"))
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()


def test_inventory_import_and_normal_order_cannot_create_duplicate_unsold_accounts(v1_engine, concurrency_schema_template, monkeypatch):
    from importlib import import_module
    from app.business.orders.importing.parsing.parser import parse_order_import
    from app.core.security import CurrentUser
    from app.domain.trade_models.account import Account

    importer = import_module('app.business.orders.importing.execute')
    order_create = import_module('app.business.orders.creation.create')
    database = f"heijin_import_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    imported_lock = Event()
    resume_import = Event()
    normal_checked = Event()
    normal_attempted = Event()
    import_attempted = Event()
    original_reserve = importer.reserve_stock_numbers
    original_create = order_create._create_inline_inventory_account

    def pause_after_reserve(*args, **kwargs):
        result = original_reserve(*args, **kwargs)
        imported_lock.set()
        assert resume_import.wait(10)
        return result

    def mark_normal_checked(*args, **kwargs):
        normal_checked.set()
        return original_create(*args, **kwargs)

    monkeypatch.setattr(importer, 'reserve_stock_numbers', pause_after_reserve)
    monkeypatch.setattr(order_create, '_create_inline_inventory_account', mark_normal_checked)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor='pytest', include_example_data=True)
            session.add(User(username='pytest', display_name='测试', password_hash='unused'))
            session.commit()
        user = CurrentUser.build(id=1, username='pytest', roles=('ADMIN',), owner_scope='ALL')
        tables = parse_order_import('订单.csv', ('库存编号,订单号,业务类型,入库操作人,游戏账号/产品,回收价\n'
                                               'KU_00991,DG0991,代挂,pytest,race-account,\n').encode())

        def do_import():
            with factory() as session:
                def observe_lock(_conn, _cursor, statement, _parameters, _context, _many):
                    if 'pg_advisory_xact_lock' in statement.lower():
                        import_attempted.set()
                event.listen(session.connection(), 'before_cursor_execute', observe_lock)
                try:
                    importer.execute_order_import(session, tables, existing='skip', sections=set(), user=user)
                    session.commit()
                    return 'created'
                except Validation as exc:
                    session.rollback()
                    return f'rejected: {exc.message} {exc.details}'

        def do_order():
            with factory() as session:
                def observe_lock(_conn, _cursor, statement, _parameters, _context, _many):
                    if 'pg_advisory_xact_lock' in statement.lower():
                        normal_attempted.set()
                event.listen(session.connection(), 'before_cursor_execute', observe_lock)
                try:
                    create_order(session, form_extra={"business_responsible_ids": [1]}, order_type='DG', trade_date=date(2026, 10, 17), actor='pytest',
                                 account_snapshot={'game_account': 'race-account'})
                    session.commit()
                    return 'created'
                except Validation as exc:
                    session.rollback()
                    return f'rejected: {exc.message} {exc.details}'

        with ThreadPoolExecutor(max_workers=2) as executor:
            imported = executor.submit(do_import)
            try:
                assert imported_lock.wait(10), f'导入未进入库存编号锁: {imported.result() if imported.done() else "超时"}'
                normal = executor.submit(do_order)
                assert normal_attempted.wait(10), f'建单未尝试获取账号锁: {normal.result() if normal.done() else "超时"}'
                assert not normal_checked.wait(0.2), '导入期间建单越过账号锁'
            finally:
                resume_import.set()
            outcomes = [imported.result(timeout=15), normal.result(timeout=15)]
        assert outcomes[0] == 'created' and outcomes[1].startswith('rejected:'), outcomes
        with factory() as session:
            accounts = session.scalars(select(Account).where(Account.game_account == 'race-account', Account.status == 'WAITING')).all()
            assert len(accounts) == 1, f'并发产生 {len(accounts)} 条未售库存: {outcomes}'

        # 反向顺序：普通建单先持锁，导入需等待提交并重新检查库存。
        monkeypatch.setattr(importer, 'reserve_stock_numbers', original_reserve)
        import_attempted.clear()
        tables = parse_order_import('订单.csv', ('库存编号,订单号,业务类型,入库操作人,游戏账号/产品,回收价\n'
                                               'KU_00999,DG0999,代挂,pytest,race-reverse,\n').encode())
        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            create_order(first, form_extra={"business_responsible_ids": [1]}, order_type='DG', trade_date=date(2026, 10, 17), actor='pytest',
                         account_snapshot={'game_account': 'race-reverse'})
            imported = executor.submit(do_import)
            assert import_attempted.wait(10), '导入未尝试获取账号锁'
            assert not imported.done(), '普通建单未提交时导入越过账号锁'
            first.commit()
            outcome = imported.result(timeout=15)
            assert outcome.startswith('rejected:'), outcome
        with factory() as session:
            accounts = session.scalars(select(Account).where(Account.game_account == 'race-reverse', Account.status == 'WAITING')).all()
            assert len(accounts) == 1
    finally:
        resume_import.set()
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()


@pytest.mark.parametrize("same_pool", [True, False])
def test_concurrent_withdrawals_share_one_profit_limit(v1_engine, concurrency_schema_template, same_pool):
    """两笔各自足额，合计超额。等待第一笔提交后，第二笔必须按新余额和剩余利润重算。"""
    from app.core.security import CurrentUser, ROLE_SUPER_ADMIN

    database = f"heijin_withdrawal_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=3)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        user = CurrentUser.build(id=1, username="pytest", roles=[ROLE_SUPER_ADMIN])
        fields = dict(ledger_type="STUDIO", occurred_on=date.today(), actor=user.username, user=user)
        with factory.begin() as db:
            seed_foundation(db, actor="pytest", include_example_data=True)
            db.flush()
            first, second = db.scalars(select(Pool.id).where(Pool.status == "ACTIVE").order_by(Pool.id).limit(2))
            create_cashflow(db, pool_id=first, direction="IN", category="OTHER", amount="100", **fields)
            create_cashflow(db, pool_id=second, direction="IN", category="投资款", amount="100", **fields)

        started = Event()

        def withdraw():
            with factory.begin() as db:
                db.connection()
                started.set()
                create_cashflow(db, pool_id=first if same_pool else second, direction="OUT",
                                category="利润提取", amount="60", **fields)

        with ThreadPoolExecutor(max_workers=1) as executor:
            with factory.begin() as db:
                create_cashflow(db, pool_id=first, direction="OUT", category="利润提取", amount="60", **fields)
                pending = executor.submit(withdraw)
                assert started.wait(5)
                with pytest.raises(FutureTimeout):
                    pending.result(timeout=0.2)
            with pytest.raises(Validation, match="账户可用余额" if same_pool else "累计未提取利润"):
                pending.result(timeout=10)
        with factory() as db:
            assert len(db.scalars(select(Cashflow.id).where(Cashflow.category == "利润提取")).all()) == 1
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()


def test_simultaneous_order_sales_and_refunds_post_once(v1_engine, concurrency_schema_template):
    """同单两次售出、两次足额退款分别只允许一笔入账。"""
    from threading import Barrier
    from app.business.orders.event_processing.events import post_event

    database = f"heijin_sale_refund_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=3)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory.begin() as db:
            seed_foundation(db, actor="pytest", include_example_data=True)
            db.add(User(username="pytest", display_name="测试", password_hash="unused"))
            db.flush()
            oid = create_order(db, form_extra={"business_responsible_ids": [1]}, order_type="HS",
                               trade_date=date(2026, 11, 1), actor="pytest",
                               account_snapshot={"game_account": "race", "game_type": "王者荣耀"}).id
            post_event(db, oid, event_type="BUY", amount="100", pool_id=1, occurred_on=date(2026, 11, 1), actor="pytest")

        def race(kind, day, **extra):
            barrier = Barrier(2)

            def write():
                with factory() as session:
                    barrier.wait(timeout=10)
                    try:
                        evt, _ = post_event(session, oid, event_type=kind, amount="150", pool_id=1,
                                            occurred_on=date(2026, 11, day), actor="pytest", **extra)
                    except AppError as error:
                        assert error.http_status in (409, 422)
                        return None
                    session.commit()
                    return evt.id

            with ThreadPoolExecutor(2) as pool:
                jobs = [pool.submit(write) for _ in range(2)]
                results = [job.result() for job in jobs]
            assert results.count(None) == 1
            return next(result for result in results if result is not None)

        sale = race("SELL", 2)
        race("CANCEL", 3, offset_event_id=sale, reason="退回")
        with factory() as db:
            flows = db.execute(select(Cashflow.direction, Cashflow.amount)
                               .where(Cashflow.order_id == oid).order_by(Cashflow.id)).all()
            assert flows == [("OUT", 100), ("IN", 150), ("OUT", 150)]
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()
