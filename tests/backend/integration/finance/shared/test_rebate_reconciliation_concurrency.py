"""REVERSAL-02 同一笔流水的冲销、编辑和删除必须串行检查。"""

from _deposit_test_data import deposit_counterparty

from concurrent.futures import ThreadPoolExecutor

from datetime import date

from threading import Event

from uuid import uuid4

import pytest


from sqlalchemy import create_engine, event, select

from sqlalchemy.orm import sessionmaker

from app.core.errors import AppError, Validation



from app.domain.foundation import AuditLog, Pool

from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation

from app.domain.trade_models.deposit_rebate import Deposit, RebateRecord

from app.domain.trade_models.order import OrderEvent

from app.domain.users import User




from app.finance.deposits.lifecycle import return_deposit, lose_deposit, cancel_deposit

from app.finance.deposits.writes import create_deposit, update_deposit

from app.finance.reconciliation.create import create_reconciliation

from app.finance.reconciliation.resolve import resolve_reconciliation




from app.finance.cashflow.writes.reverse import reverse_cashflow

from app.settings.field_definitions.seeds import seed_foundation

from app.business.orders.creation.create import create_order

from app.business.inventory.account_create import create_account

from app.finance.rebate.rebate_create import create_rebate

from app.finance.rebate.rebates import delete_rebate, update_rebate

pytestmark = pytest.mark.db


@pytest.mark.parametrize("first_action", ["edit", "reconcile"])
@pytest.mark.parametrize("edit_kind", ["order", "rebate"])
def test_reconciliation_and_amount_edit_serialize(v1_engine, concurrency_schema_template, first_action, edit_kind):
    from app.business.orders.event_processing.events import post_event
    from app.business.shared.order_detail.editing.editor import edit_execution_detail
    from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser
    from app.finance.reconciliation.create import _system_balance_as_of

    database = f"heijin_recon_edit_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            session.flush()
            account = create_account(session, game_account="reconciliation-edit-race", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
            order = create_order(session, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            if edit_kind == "order":
                action, _ = post_event(session, order.id, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
                rebate_id = None
            else:
                rebate = create_rebate(session, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
                rebate_id = rebate.id
                action = session.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
            flow = session.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
            order_id, event_id, pool_id = order.id, action.id, flow.pool_id
            session.commit()

        user = CurrentUser(id=1, username="pytest", roles=("ADMIN",), owner_scope="ALL")
        payload = ExecutionEditRequest.model_validate({"events": [{"id": event_id, "expected_amount": "100", "amount": "200"}]})
        reached, proceed, first_locked_pool = Event(), Event(), Event()

        def action(session, name):
            if name == "edit":
                if edit_kind == "order":
                    edit_execution_detail(session, order_id, payload, user)
                else:
                    update_rebate(session, rebate_id, amount="200", actor="pytest", user=user)
            else:
                create_reconciliation(session, pool_id=pool_id, reconciled_on=day,
                                      statement_balance="0", reason="核对", actor="pytest")

        def second_action():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from pools" in sql and "for no key update" in sql and first_locked_pool.is_set():
                        reached.set()
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    legacy_snapshot = first_action == "edit" and "from cashflow" in sql and "sum(" in sql
                    legacy_guard = first_action == "reconcile" and (
                        "from reconciliations" in sql or
                        (edit_kind == "rebate" and "from cashflow" in sql and "for update" in sql)
                    )
                    if not first_locked_pool.is_set() and not reached.is_set() and (legacy_snapshot or legacy_guard):
                        reached.set()
                        assert proceed.wait(10)
                event.listen(session.connection(), "before_cursor_execute", before)
                event.listen(session.connection(), "after_cursor_execute", after)
                try:
                    action(session, "reconcile" if first_action == "edit" else "edit")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            def first_after(_conn, _cursor, statement, _parameters, _context, _many):
                sql = statement.lower()
                if "from pools" in sql and "for no key update" in sql:
                    first_locked_pool.set()
            event.listen(first.connection(), "after_cursor_execute", first_after)
            action(first, first_action)
            # 对账本身始终加池锁；编辑只有修复后才加相同的锁。
            if first_action == "reconcile":
                first_locked_pool.clear()
                # 第二个编辑若使用池锁会先报告等待；旧实现会报告已过对账检查。
                def editing_before(_conn, _cursor, statement, _parameters, _context, _many):
                    if "from pools" in statement.lower() and "for no key update" in statement.lower():
                        reached.set()
                # 通过下方连接监听统一捕获，不改变事务时序。
                event.listen(engine, "before_cursor_execute", editing_before)
            future = executor.submit(second_action)
            try:
                assert reached.wait(10), "第二个操作未到达资金账户锁或对账检查"
                first.commit()
            finally:
                proceed.set()
                if first_action == "reconcile":
                    event.remove(engine, "before_cursor_execute", editing_before)
            assert future.result(timeout=10) == "accepted"

        with factory() as session:
            recon = session.scalar(select(Reconciliation).where(Reconciliation.pool_id == pool_id))
            snapshot = session.scalar(select(BalanceSnapshot).where(BalanceSnapshot.pool_id == pool_id))
            expected = 200 if first_action == "edit" else 100
            assert recon.system_balance == (expected if edit_kind == "rebate" else -expected)
            assert snapshot.balance == recon.system_balance
            assert _system_balance_as_of(session, pool_id, day) == (200 if edit_kind == "rebate" else -200)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_rebate_edit_and_rejected_reversal_serialize(v1_engine, concurrency_schema_template):
    database = f"heijin_rebate_reverse_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            account = create_account(session, game_account="rebate-reversal", business_mode="SELF",
                                     inventory_type="RECOVERY", actor="pytest")
            order = create_order(session, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            rebate = create_rebate(session, source_order_id=order.id, rebate_type="BUY", amount="100",
                                   collected_on=day, actor="pytest")
            action = session.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
            flow = session.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
            rebate_id, event_id, flow_id, flow_no = rebate.id, action.id, flow.id, flow.flow_no
            session.commit()

        reached, proceed = Event(), Event()
        def run_action(session, action_name):
            if action_name == "reverse":
                reverse_cashflow(session, flow_id, reversed_on=day, actor="pytest", reason="错录")
            else:
                update_rebate(session, rebate_id, amount="200", actor="pytest")

        def second_action():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from cashflow" in sql and "for update" in sql:
                        reached.set()
                def after(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from cashflow" in sql and "for update" not in sql and not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)
                event.listen(session.connection(), "before_cursor_execute", before)
                event.listen(session.connection(), "after_cursor_execute", after)
                try:
                    run_action(session, "reverse")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            run_action(first, "edit")
            future = executor.submit(second_action)
            try:
                assert reached.wait(10), "第二个操作未到达流水查询"
                first.commit()
            finally:
                proceed.set()
            assert future.result(timeout=10) == "rejected"

        with factory() as session:
            rebate = session.get(RebateRecord, rebate_id)
            action = session.get(OrderEvent, event_id)
            flow = session.get(Cashflow, flow_id)
            reversal = session.scalar(select(Cashflow).where(Cashflow.source_type == "REVERSAL", Cashflow.source_id == flow_no))
            assert [rebate.amount, action.amount, flow.amount] == [200] * 3
            assert reversal is None
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_concurrent_rebate_edits_keep_record_event_and_flow_consistent(v1_engine, concurrency_schema_template):
    database = f"heijin_rebate_concurrency_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            account = create_account(session, game_account="rebate-concurrent", business_mode="SELF",
                                     inventory_type="RECOVERY", actor="pytest")
            order = create_order(session, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            rebate = create_rebate(session, source_order_id=order.id, rebate_type="BUY", amount="100",
                                   collected_on=day, actor="pytest")
            rebate_id, rebate_no = rebate.id, rebate.rebate_no
            session.commit()

        reached, proceed = Event(), Event()
        with factory() as second:
            # 模拟路由或其他调用方提前读取返点记录。
            preloaded = second.get(RebateRecord, rebate_id)
            assert preloaded.amount == 100
            def before(_conn, _cursor, statement, _parameters, _context, _many):
                sql = statement.lower()
                if (("from rebate_records" in sql and "for update" in sql) or "from order_events" in sql
                        or ("from pools" in sql and "for no key update" in sql)):
                    if not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)
            event.listen(second.connection(), "before_cursor_execute", before)

            def edit_date():
                update_rebate(second, rebate_id, collected_on=date(2026, 11, 2), actor="second")
                second.commit()

            with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
                update_rebate(first, rebate_id, amount="200", actor="first")
                future = executor.submit(edit_date)
                try:
                    assert reached.wait(10), "第二次编辑未到达返点或事件查询"
                    first.commit()
                finally:
                    proceed.set()
                future.result(timeout=10)

        with factory() as session:
            rebate = session.get(RebateRecord, rebate_id)
            action = session.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate_no))
            flow = session.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
            assert [rebate.amount, action.amount, flow.amount] == [200, 200, 200]
            assert [rebate.collected_on, action.occurred_on, flow.occurred_on] == [date(2026, 11, 2)] * 3
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_concurrent_rebate_corrections_create_only_one_reversal(v1_engine, concurrency_schema_template):
    database = f"heijin_rebate_correction_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            order = create_order(session, order_type="DG", trade_date=date(2026, 11, 1), actor="pytest")
            rebate = create_rebate(session, source_order_id=order.id, rebate_type="SELL", amount="100",
                                   collected_on=date(2026, 11, 1), actor="pytest")
            rebate_id = rebate.id
            session.commit()
        reached = Event()
        def correct_again():
            with factory() as session:
                def before(_conn, _cursor, statement, _parameters, _context, _many):
                    sql = statement.lower()
                    if "from pools" in sql and "for no key update" in sql:
                        reached.set()
                event.listen(session.connection(), "before_cursor_execute", before)
                try:
                    delete_rebate(session, rebate_id, actor="second")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"
        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            delete_rebate(first, rebate_id, actor="first")
            future = executor.submit(correct_again)
            try:
                assert reached.wait(10), "第二次撤销未到达账户锁"
            finally:
                first.commit()
            assert future.result(timeout=10) == "rejected"
        with factory() as session:
            reversals = session.scalars(select(Cashflow).where(Cashflow.source_type == "REVERSAL")).all()
            assert len(reversals) == 1 and reversals[0].amount == 100
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

def test_concurrent_reconciliation_creation_keeps_one_snapshot(v1_engine, concurrency_schema_template):
    database = f"heijin_recon_concurrency_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            pool_id = session.scalar(select(Pool.id).where(Pool.code == "pool_01"))
            session.commit()
        reached, proceed = Event(), Event()
        day = date(2026, 11, 1)

        def second():
            with factory() as session:
                connection = session.connection()
                def before(_conn, _cursor, sql, _parameters, _context, _many):
                    sql = sql.lower()
                    if "from pools" in sql and "for no key update" in sql:
                        reached.set()
                def after(_conn, _cursor, sql, _parameters, _context, _many):
                    if "from reconciliations" in sql.lower() and not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)
                event.listen(connection, "before_cursor_execute", before)
                event.listen(connection, "after_cursor_execute", after)
                try:
                    create_reconciliation(session, pool_id=pool_id, reconciled_on=day,
                                          statement_balance="0", actor="pytest")
                    session.commit()
                    return "accepted"
                except Validation:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            create_reconciliation(first, pool_id=pool_id, reconciled_on=day,
                                  statement_balance="0", actor="pytest")
            future = executor.submit(second)
            try:
                assert reached.wait(10), "第二次对账未到达检查"
                first.commit()
            finally:
                proceed.set()
            assert future.result(timeout=10) == "rejected"
        with factory() as session:
            assert len(session.scalars(select(Reconciliation)).all()) == 1
            assert len(session.scalars(select(BalanceSnapshot)).all()) == 1
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()

@pytest.mark.parametrize("action", ["return", "partial", "loss", "cancel", "edit", "cancel_first", "resolve"])
def test_deposit_and_reconciliation_competing_actions_are_serialized(v1_engine, concurrency_schema_template, action):
    database = f"heijin_fund_concurrency_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        day = date(2026, 11, 1)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused"))
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            pool_id = pool.id
            if action == "resolve":
                row = create_reconciliation(session, pool_id=pool_id, reconciled_on=day,
                                            statement_balance="1", reason="差额待核实", actor="pytest")
            else:
                row = create_deposit(session, counterparty_id=deposit_counterparty(session), pool_id=pool_id, amount="100", paid_on=day, actor="pytest")
            row_id = row.id
            session.commit()
        reached, proceed = Event(), Event()
        table = "reconciliations" if action == "resolve" else "deposits"

        def second():
            with factory() as session:
                # 路由可能提前读取实体；加锁时仍必须刷新会话里的旧对象。
                preloaded = session.get(Reconciliation if action == "resolve" else Deposit, row_id)
                assert preloaded is not None
                connection = session.connection()

                def before(_conn, _cursor, sql, _parameters, _context, _many):
                    sql = sql.lower()
                    if f"from {table}" in sql and "for update" in sql:
                        reached.set()

                def after(_conn, _cursor, sql, _parameters, _context, _many):
                    if f"from {table}" in sql.lower() and not reached.is_set():
                        reached.set()
                        assert proceed.wait(10)

                event.listen(connection, "before_cursor_execute", before)
                event.listen(connection, "after_cursor_execute", after)
                try:
                    if action in {"return", "partial", "cancel_first"}:
                        return_deposit(session, row_id, amount="40" if action == "partial" else "60", released_on=day, actor="pytest")
                    elif action == "loss":
                        lose_deposit(session, row_id, amount="60", lost_on=day, category="OTHER", reason="损失", actor="pytest")
                    elif action == "cancel":
                        cancel_deposit(session, row_id, cancelled_on=day, reason="取消", actor="pytest")
                    elif action == "edit":
                        update_deposit(session, row_id, counterparty_id=deposit_counterparty(session), pool_id=pool_id, amount="200", paid_on=day, actor="pytest")
                    else:
                        resolve_reconciliation(session, row_id, actor="pytest", reason="第二次核销")
                    session.commit()
                    return "accepted"
                except AppError:
                    session.rollback()
                    return "rejected"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            if action == "resolve":
                resolve_reconciliation(first, row_id, actor="pytest", reason="首次核销")
            elif action == "cancel_first":
                cancel_deposit(first, row_id, cancelled_on=day, reason="取消", actor="pytest")
            else:
                return_deposit(first, row_id, amount="60", released_on=day, actor="pytest")
            future = executor.submit(second)
            try:
                assert reached.wait(10), "并发请求未到达记录读取"
                first.commit()
            finally:
                proceed.set()
            assert future.result(timeout=10) == ("accepted" if action == "partial" else "rejected")
        with factory() as session:
            if action == "resolve":
                row = session.get(Reconciliation, row_id)
                assert row.status == "RESOLVED" and row.reason == "差额待核实; 首次核销"
                assert len(session.scalars(select(AuditLog).where(AuditLog.entity_type == "reconciliation", AuditLog.action == "RECONCILIATION_RESOLVE")).all()) == 1
            elif action == "cancel_first":
                row = session.get(Deposit, row_id)
                assert row.status == "CANCELLED" and row.returned_amount == 100
                flows = session.scalars(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(row_id))).all()
                assert sorted(flow.category for flow in flows) == ["DEPOSIT_CANCEL", "DEPOSIT_HOLD"]
            else:
                row = session.get(Deposit, row_id)
                assert row.returned_amount == (100 if action == "partial" else 60)
                assert row.lost_amount == 0 and row.paid_amount == 100
                flows = session.scalars(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(row_id))).all()
                assert sorted(flow.category for flow in flows) == ["DEPOSIT_HOLD"] + ["DEPOSIT_RELEASE"] * (2 if action == "partial" else 1)
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin.dispose()
