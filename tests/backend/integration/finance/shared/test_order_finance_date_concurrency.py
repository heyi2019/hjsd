"""REVERSAL-02 同一笔流水的冲销、编辑和删除必须串行检查。"""

from _deposit_test_data import deposit_counterparty

from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout

from datetime import date

from threading import Event

from uuid import uuid4

import pytest

from _execution_snapshot import event_original

from sqlalchemy import create_engine, event, select

from sqlalchemy.orm import sessionmaker




from app.domain.foundation import Pool

from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation

from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord

from app.domain.trade_models.order import OrderEvent

from app.domain.users import User




from app.finance.deposits.lifecycle import return_deposit

from app.finance.deposits.writes import create_deposit

from app.finance.reconciliation.create import create_reconciliation


from app.finance.cashflow.writes.create import create_cashflow



from app.finance.cashflow.writes.reverse import reverse_cashflow

from app.settings.field_definitions.seeds import seed_foundation

from app.business.orders.creation.create import create_order

from app.business.inventory.account_create import create_account

from app.finance.rebate.rebate_create import create_rebate

from app.finance.rebate.rebates import update_rebate

pytestmark = pytest.mark.db


def test_rebate_service_and_order_date_edit_keep_latest_data(v1_engine, concurrency_schema_template):
    from app.business.shared.order_detail.editing.editor import edit_execution_detail
    from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser

    database = f"heijin_rebate_date_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            account = create_account(session, game_account="rebate-date-race", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
            order = create_order(session, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            rebate = create_rebate(session, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
            action = session.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
            flow = session.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
            order_id, rebate_id, event_id, flow_id = order.id, rebate.id, action.id, flow.id
            session.commit()
        reached = Event()

        def edit_date():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if ("from orders" in sql and "for update" in sql) or ("from pools" in sql and "for no key update" in sql):
                        reached.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                user = CurrentUser(id=1, username="pytest", roles=("ADMIN",), owner_scope="ALL")
                payload = ExecutionEditRequest.model_validate({"events": [{"id": event_id, "expected_amount": "100", "amount": "100", "occurred_at": "2026-11-02T12:00:00", "expected": event_original(session, event_id, 'occurred_at')}]})
                edit_execution_detail(session, order_id, payload, user)
                session.commit()

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            update_rebate(first, rebate_id, note="新备注", actor="pytest")
            future = executor.submit(edit_date)
            assert reached.wait(10), "订单编辑未到达事务锁"
            first.commit()
            future.result(timeout=10)
        with factory() as session:
            rebate = session.get(RebateRecord, rebate_id)
            action = session.get(OrderEvent, event_id)
            flow = session.get(Cashflow, flow_id)
            assert rebate.note == action.note == "新备注"
            assert rebate.collected_on == action.occurred_on == flow.occurred_on == date(2026, 11, 2)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_order_date_shift_and_new_deposit_keep_matching_dates(v1_engine, concurrency_schema_template):
    from app.business.orders.mutations import update_order

    database = f"heijin_order_deposit_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        old_day, new_day = date(2026, 11, 1), date(2026, 11, 11)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            order = create_order(session, order_type="HS", trade_date=old_day, actor="pytest")
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            order_id, pool_id = order.id, pool.id
            session.commit()

        deposits_read, resume_shift, writer_reached = Event(), Event(), Event()

        def shift():
            with factory() as session:
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from deposits" in sql and "for update" in sql:
                        deposits_read.set()
                        assert resume_shift.wait(10)
                event.listen(session.connection(), "after_cursor_execute", after)
                update_order(session, order_id, trade_date=new_day, actor="pytest")
                session.commit()

        def create():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "insert into deposits" in sql or ("from orders" in sql and "for update" in sql):
                        writer_reached.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                create_deposit(session, counterparty_id=deposit_counterparty(session), pool_id=pool_id, amount="50", paid_on=old_day,
                               source_order_id=order_id, actor="pytest")
                session.commit()

        with ThreadPoolExecutor(max_workers=2) as executor:
            shift_future = executor.submit(shift)
            try:
                assert deposits_read.wait(10), "订单日期更新未到达押金查询"
                create_future = executor.submit(create)
                assert writer_reached.wait(10), "押金登记未到达并发点"
                try:
                    create_future.result(timeout=0.5)
                except FutureTimeout:
                    pass
            finally:
                resume_shift.set()
            shift_future.result(timeout=10)
            create_future.result(timeout=10)

        with factory() as session:
            deposit = session.scalar(select(Deposit).where(Deposit.source_order_id == order_id))
            flow = session.scalar(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(deposit.id)))
            assert deposit.paid_on == flow.occurred_on
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_order_date_shift_and_deposit_return_do_not_deadlock(v1_engine, concurrency_schema_template):
    from app.business.orders.mutations import update_order

    database = f"heijin_order_return_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        old_day, new_day = date(2026, 11, 1), date(2026, 11, 11)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            order = create_order(session, order_type="HS", trade_date=old_day, actor="pytest")
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            deposit = create_deposit(session, counterparty_id=deposit_counterparty(session), pool_id=pool.id, amount="50", paid_on=old_day,
                                     source_order_id=order.id, actor="pytest")
            order_id, deposit_id = order.id, deposit.id
            session.commit()

        return_locked, resume_return, shift_started = Event(), Event(), Event()

        def release():
            with factory() as session:
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from deposits" in sql and "for update" in sql:
                        return_locked.set()
                        assert resume_return.wait(10)
                event.listen(session.connection(), "after_cursor_execute", after)
                return_deposit(session, deposit_id, amount="20", released_on=old_day, actor="pytest")
                session.commit()

        def shift():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if ("from deposits" in sql and "for update" in sql) or ("from orders" in sql and "for update" in sql):
                        shift_started.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                update_order(session, order_id, trade_date=new_day, actor="pytest")
                session.commit()

        with ThreadPoolExecutor(max_workers=2) as executor:
            return_future = executor.submit(release)
            try:
                assert return_locked.wait(10), "押金退还未到达记录锁"
                shift_future = executor.submit(shift)
                assert shift_started.wait(10), "订单日期更新未开始加锁"
                try:
                    shift_future.result(timeout=0.5)
                except FutureTimeout:
                    pass
            finally:
                resume_return.set()
            return_future.result(timeout=10)
            shift_future.result(timeout=10)

        with factory() as session:
            deposit = session.get(Deposit, deposit_id)
            flows = session.scalars(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(deposit_id))).all()
            assert deposit.paid_on == deposit.released_on == new_day
            assert {flow.occurred_on for flow in flows} == {new_day}
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_order_date_shift_keeps_concurrent_rebate_date_edit(v1_engine, concurrency_schema_template):
    from datetime import timedelta
    from app.business.orders.mutations import update_order

    database = f"heijin_order_rebate_shift_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        old_day, new_day = date(2026, 11, 1), date(2026, 11, 11)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            order = create_order(session, order_type="HS", trade_date=old_day, actor="pytest")
            rebate = create_rebate(session, source_order_id=order.id, rebate_type="BUY", amount="10",
                                   collected_on=old_day, actor="pytest")
            order_id, rebate_id, rebate_no = order.id, rebate.id, rebate.rebate_no
            session.commit()

        shift_started, flow_update_attempted = Event(), Event()

        def shift():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from orders" in sql and "for update" in sql:
                        shift_started.set()
                    if "update cashflow" in sql:
                        flow_update_attempted.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                update_order(session, order_id, trade_date=new_day, actor="pytest")
                session.commit()

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            update_rebate(first, rebate_id, collected_on=old_day + timedelta(days=1), actor="pytest")
            future = executor.submit(shift)
            assert shift_started.wait(10), "订单日期更新未开始加锁"
            flow_update_attempted.wait(0.5)
            first.commit()
            future.result(timeout=10)

        with factory() as session:
            rebate = session.get(RebateRecord, rebate_id)
            action = session.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate_no))
            flow = session.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
            assert rebate.collected_on == action.occurred_on == flow.occurred_on == new_day + timedelta(days=1)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_order_date_shift_and_cashflow_reversal_do_not_deadlock(v1_engine, concurrency_schema_template):
    from app.business.orders.mutations import update_order

    database = f"heijin_order_reverse_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        old_day, new_day = date(2026, 11, 1), date(2026, 11, 11)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            order = create_order(session, order_type="HS", trade_date=old_day, actor="pytest")
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            flow = create_cashflow(session, pool_id=pool.id, order_id=order.id, amount="50", occurred_on=old_day,
                                   direction="OUT", category="OTHER", actor="pytest")
            order_id, flow_id, flow_no = order.id, flow.id, flow.flow_no
            session.commit()

        flow_locked, resume_reverse, shift_started = Event(), Event(), Event()

        def reverse():
            with factory() as session:
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from cashflow" in sql and "for update" in sql:
                        flow_locked.set()
                        assert resume_reverse.wait(10)
                event.listen(session.connection(), "after_cursor_execute", after)
                reverse_cashflow(session, flow_id, reversed_on=old_day, reason="更正", actor="pytest")
                session.commit()

        def shift():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from orders" in sql and "for update" in sql:
                        shift_started.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                update_order(session, order_id, trade_date=new_day, actor="pytest")
                session.commit()

        with ThreadPoolExecutor(max_workers=2) as executor:
            reverse_future = executor.submit(reverse)
            try:
                assert flow_locked.wait(10), "流水冲销未到达记录锁"
                shift_future = executor.submit(shift)
                assert shift_started.wait(10), "订单日期更新未开始加锁"
                try:
                    shift_future.result(timeout=0.5)
                except FutureTimeout:
                    pass
            finally:
                resume_reverse.set()
            reverse_future.result(timeout=10)
            shift_future.result(timeout=10)

        with factory() as session:
            flows = session.scalars(select(Cashflow).where(Cashflow.order_id == order_id)).all()
            assert len(flows) == 2
            assert {flow.occurred_on for flow in flows} == {new_day}
            assert any(flow.source_type == "REVERSAL" and flow.source_id == flow_no for flow in flows)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_reconciliation_sees_one_committed_order_date_shift(v1_engine, concurrency_schema_template):
    from datetime import timedelta
    from app.business.orders.mutations import update_order
    from app.finance.reconciliation.create import _system_balance_as_of

    database = f"heijin_shift_recon_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        cutoff, new_day = day + timedelta(days=5), day + timedelta(days=10)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            order = create_order(session, order_type="HS", trade_date=day, actor="pytest")
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            for direction, amount in (("OUT", "100"), ("IN", "50")):
                create_cashflow(session, pool_id=pool.id, order_id=order.id, amount=amount, occurred_on=day,
                                direction=direction, category="OTHER", actor="pytest")
            order_id, pool_id = order.id, pool.id
            session.commit()

        with factory() as shifting, factory() as reconciling:
            update_order(shifting, order_id, trade_date=new_day, actor="pytest")
            recon = create_reconciliation(reconciling, pool_id=pool_id, reconciled_on=cutoff,
                                          statement_balance="0", reason="核对", actor="pytest")
            assert recon.system_balance == -50
            recon_id = recon.id
            shifting.commit()
            reconciling.commit()
        with factory() as session:
            snapshot = session.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon_id))
            assert snapshot.balance == session.get(Reconciliation, recon_id).system_balance == -50
            assert _system_balance_as_of(session, pool_id, cutoff) == 0
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()
