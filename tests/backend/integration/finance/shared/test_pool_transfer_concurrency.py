"""REVERSAL-02 资金账户和划转并发时保持一致。"""


from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout

from datetime import date

from threading import Barrier, Event

from uuid import uuid4

import pytest


from sqlalchemy import create_engine, event, select

from sqlalchemy.orm import sessionmaker

from app.core.errors import AppError, Validation


from app.domain.enums import AccountingAttribute, Direction

from app.domain.foundation import Pool

from app.domain.trade_models.cashflow import Cashflow



from app.domain.users import User

from app.finance.overview.balances import pool_balance

from app.finance.transfers.transfer_create import create_transfer

from app.finance.transfers.transfer_repair import repair_transfer





from app.finance.cashflow.writes.create import create_cashflow




from app.settings.field_definitions.seeds import seed_foundation

from app.business.orders.creation.create import create_order

from app.business.inventory.account_create import create_account



pytestmark = pytest.mark.db


def test_concurrent_transfer_repairs_only_create_one_counterpart(v1_engine, concurrency_schema_template):
    database = f"heijin_repair_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            source = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            target = session.scalar(select(Pool).where(Pool.code == "pool_02"))
            target_id = target.id
            session.add(Cashflow(flow_no="TEST-REPAIR-OUT", pool_id=source.id,
                                 occurred_on=date(2026, 11, 1), direction="OUT", amount=100,
                                 source_type="TRANSFER", source_id="TRF-REPAIR-TEST",
                                 accounting_attribute="INTERNAL_TRANSFER", category="TRANSFER",
                                 created_by="pytest", updated_by="pytest"))
            session.commit()
        reached, proceed = Event(), Event()

        def competing_repair():
            with factory() as session:
                connection = session.connection()

                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "cashflow" in sql and "for update" in sql:
                        reached.set()

                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "where cashflow.source_type =" in sql and not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)

                event.listen(connection, "before_cursor_execute", before)
                event.listen(connection, "after_cursor_execute", after)
                try:
                    repair_transfer(session, "TRF-REPAIR-TEST", counterpart_pool_id=target_id,
                                    actor="pytest", reason="补齐")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            repair_transfer(first, "TRF-REPAIR-TEST", counterpart_pool_id=target_id,
                            actor="pytest", reason="补齐")
            future = executor.submit(competing_repair)
            try:
                assert reached.wait(10), "第二次修复未到达查询"
                first.commit()
            finally:
                proceed.set()
            assert future.result(timeout=10) == "rejected"
        with factory() as session:
            flows = session.scalars(select(Cashflow).where(Cashflow.source_id == "TRF-REPAIR-TEST")).all()
            assert len(flows) == 2
            assert sorted(flow.direction for flow in flows) == ["IN", "OUT"]
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_concurrent_transfers_remain_paired_with_negative_balance(v1_engine, concurrency_schema_template):
    database = f"heijin_transfer_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            source = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            target = session.scalar(select(Pool).where(Pool.code == "pool_02"))
            source_id, target_id = source.id, target.id
            session.add(Cashflow(flow_no="TEST-CONCURRENT-IN", pool_id=source_id,
                                 occurred_on=date(2026, 11, 1), direction=Direction.IN.value,
                                 accounting_attribute=AccountingAttribute.SELF_REVENUE.value,
                                 category="OTHER", amount=100, created_by="pytest", updated_by="pytest"))
            session.commit()
        ready = Barrier(2, timeout=10)

        def concurrent_transfer(from_id, to_id, amount):
            with factory() as session:
                ready.wait()
                result = create_transfer(session, source_pool_id=from_id, target_pool_id=to_id,
                                         amount=amount, occurred_on=date(2026, 11, 2), actor="pytest")
                session.commit()
                return result["transfer_id"]

        with ThreadPoolExecutor(max_workers=2) as executor:
            first = executor.submit(concurrent_transfer, source_id, target_id, "80")
            second = executor.submit(concurrent_transfer, source_id, target_id, "80")
            transfer_ids = {first.result(timeout=20), second.result(timeout=20)}
        assert len(transfer_ids) == 2

        with factory() as session:
            assert pool_balance(session, source_id)["available"] == -60
            assert pool_balance(session, target_id)["available"] == 160
            rows = session.scalars(select(Cashflow).where(Cashflow.source_id.in_(transfer_ids))).all()
            assert len(rows) == 4
            for transfer_id in transfer_ids:
                pair = [row for row in rows if row.source_id == transfer_id]
                assert {(row.pool_id, row.direction, row.amount) for row in pair} == {
                    (source_id, Direction.OUT.value, 80),
                    (target_id, Direction.IN.value, 80),
                }

        # 反向并发划转同样必须完成，避免不同账户间的锁顺序造成死锁。
        ready = Barrier(2, timeout=10)
        with ThreadPoolExecutor(max_workers=2) as executor:
            forward = executor.submit(concurrent_transfer, source_id, target_id, "10")
            backward = executor.submit(concurrent_transfer, target_id, source_id, "10")
            assert forward.result(timeout=20) != backward.result(timeout=20)

        with factory() as session:
            assert pool_balance(session, source_id)["available"] == -60
            assert pool_balance(session, target_id)["available"] == 160
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_concurrent_default_pool_switches_keep_one_default(v1_engine, concurrency_schema_template):
    from app.settings.field_definitions.pools import create_pool, update_pool

    database = f"heijin_default_pool_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            second = session.scalar(select(Pool).where(Pool.code == "pool_02"))
            third = create_pool(session, name="第三账户", actor="pytest")
            second_id, third_id = second.id, third.id
            session.commit()
        reached, proceed = Event(), Event()

        def switch_second():
            with factory() as session:
                cached_second = session.get(Pool, second_id)
                assert cached_second.is_default is False
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock" in statement.lower():
                        reached.set()

                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from pools" in sql and "is_default is true" in sql and not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)

                event.listen(session.connection(), "before_cursor_execute", before)
                event.listen(session.connection(), "after_cursor_execute", after)
                update_pool(session, third_id, expected={key: getattr(session.get(Pool, third_id), key) for key in ("name", "note", "is_default")}, is_default=True, actor="pytest")
                session.commit()

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            update_pool(first, second_id, expected={key: getattr(first.get(Pool, second_id), key) for key in ("name", "note", "is_default")}, is_default=True, actor="pytest")
            future = executor.submit(switch_second)
            try:
                assert reached.wait(10), "第二次默认账户设置未到达并发点"
                first.commit()
            finally:
                proceed.set()
            future.result(timeout=10)

        with factory() as session:
            defaults = session.scalars(select(Pool).where(Pool.is_default.is_(True))).all()
            assert [pool.id for pool in defaults] == [third_id]
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_pool_delete_waits_for_cashflow_then_rejects(v1_engine, concurrency_schema_template):
    from app.settings.field_definitions.pools import create_pool, delete_pool, update_pool

    database = f"heijin_pool_delete_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            pool = create_pool(session, name="并发删除测试", actor="pytest")
            pool_id = pool.id
            session.commit()
        reached = Event()

        def remove():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock" in statement.lower() or "from pools" in statement.lower():
                        reached.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                with pytest.raises(Validation, match="已产生流水"):
                    delete_pool(session, pool_id, actor="pytest")
                session.rollback()

        with factory() as writer, ThreadPoolExecutor(max_workers=1) as executor:
            create_cashflow(writer, pool_id=pool_id, occurred_on=date(2026, 11, 1), direction="OUT", category="OTHER", amount="10", actor="pytest")
            future = executor.submit(remove)
            assert reached.wait(10)
            with pytest.raises(FutureTimeout):
                future.result(timeout=0.3)
            writer.commit()
            future.result(timeout=10)
        with factory() as session:
            assert session.get(Pool, pool_id) is not None
            assert len(session.scalars(select(Cashflow).where(Cashflow.pool_id == pool_id)).all()) == 1
            other = create_pool(session, name="先删除账户", actor="pytest")
            other_id = other.id
            session.commit()

        ready, begin_write, lock_attempted = Event(), Event(), Event()

        def write_after_delete():
            with factory() as session:
                assert session.get(Pool, other_id) is not None
                ready.set()
                assert begin_write.wait(10)
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock_shared" in statement.lower():
                        lock_attempted.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                with pytest.raises(AppError, match="资金账户不存在"):
                    create_cashflow(session, pool_id=other_id, occurred_on=date(2026, 11, 1), direction="OUT", category="OTHER", amount="10", actor="pytest")
                session.rollback()

        with factory() as remover, ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(write_after_delete)
            assert ready.wait(10)
            delete_pool(remover, other_id, actor="pytest")
            begin_write.set()
            assert lock_attempted.wait(10)
            with pytest.raises(FutureTimeout):
                future.result(timeout=0.3)
            remover.commit()
            future.result(timeout=10)
        with factory() as session:
            assert session.get(Pool, other_id) is None
            assert not session.scalars(select(Cashflow).where(Cashflow.pool_id == other_id)).all()
            editing = create_pool(session, name="待删除编辑账户", actor="pytest")
            editing_id = editing.id
            session.commit()

        ready, begin_edit, edit_lock_attempted = Event(), Event(), Event()

        def edit_after_delete():
            with factory() as session:
                item = session.get(Pool, editing_id)
                expected = {key: getattr(item, key) for key in ("name", "note", "is_default")}
                ready.set()
                assert begin_edit.wait(10)
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "pg_advisory_xact_lock" in statement.lower():
                        edit_lock_attempted.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                with pytest.raises(AppError, match="资金账户不存在"):
                    update_pool(session, editing_id, actor="pytest", expected=expected, name="不应保存")
                session.rollback()

        with factory() as remover, ThreadPoolExecutor(max_workers=1) as executor:
            future = executor.submit(edit_after_delete)
            assert ready.wait(10)
            delete_pool(remover, editing_id, actor="pytest")
            begin_edit.set()
            assert edit_lock_attempted.wait(10)
            with pytest.raises(FutureTimeout):
                future.result(timeout=0.3)
            remover.commit()
            future.result(timeout=10)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

@pytest.mark.parametrize("kind", ["manual", "order_event"])
@pytest.mark.parametrize("first_action", ["disable", "write"])
def test_pool_disable_serializes_with_new_cashflows(v1_engine, concurrency_schema_template, kind, first_action):
    from app.business.orders.event_processing.events import post_event
    from app.settings.field_definitions.pools import set_pool_status

    database = f"heijin_pool_disable_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            account = create_account(session, game_account="disable-race", business_mode="SELF",
                                     inventory_type="RECOVERY", actor="pytest")
            session.add(User(username="pytest", display_name="测试", password_hash="unused", role="ADMIN"))
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            pool_id, order_id = pool.id, order.id
            session.commit()
        reached, proceed = Event(), Event()

        def act(session, action):
            if action == "disable":
                set_pool_status(session, pool_id, "DISABLED", actor="pytest")
            elif kind == "manual":
                create_cashflow(session, pool_id=pool_id, occurred_on=day, direction="OUT",
                                category="OTHER", amount="10", actor="pytest")
            else:
                post_event(session, order_id, event_type="BUY", amount="10", occurred_on=day,
                           pool_id=pool_id, actor="pytest")

        def second():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "pg_advisory_xact_lock" in sql or (first_action == "write" and "update pools" in sql):
                        reached.set()

                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if first_action == "disable" and "from pools" in sql and "where pools.id" in sql and not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)

                event.listen(session.connection(), "before_cursor_execute", before)
                event.listen(session.connection(), "after_cursor_execute", after)
                try:
                    act(session, "write" if first_action == "disable" else "disable")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            act(first, first_action)
            future = executor.submit(second)
            try:
                assert reached.wait(10), "并发操作未到达账户校验"
                if first_action == "write":
                    with pytest.raises(FutureTimeout):
                        future.result(timeout=0.3)
                first.commit()
            finally:
                proceed.set()
            assert future.result(timeout=10) == ("rejected" if first_action == "disable" else "accepted")
        with factory() as session:
            assert session.get(Pool, pool_id).status == "DISABLED"
            flows = session.scalars(select(Cashflow).where(Cashflow.pool_id == pool_id)).all()
            assert len(flows) == (0 if first_action == "disable" else 1)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()
