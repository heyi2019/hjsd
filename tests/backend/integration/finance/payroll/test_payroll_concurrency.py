"""PAYROLL-04 工资发放与订单分润写入必须在同一订单锁上串行。"""
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import date
from threading import Event
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.write import set_allocations
from app.core.errors import Conflict, Validation
from app.core.security import CurrentUser
from app.domain.foundation import Pool
from app.domain.trade_models.order import Order
from app.domain.users import User
from app.finance.payroll.reading import period_commissions
from app.finance.payroll.disbursement import pay
from app.settings.field_definitions.seeds import seed_foundation

pytestmark = pytest.mark.db


def test_salary_payment_serializes_with_order_allocation(v1_engine, concurrency_schema_template):
    database = f"heijin_payroll_race_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}" TEMPLATE "{concurrency_schema_template}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            person = User(username="payrollrace", display_name="测试", password_hash="unused")
            session.add(person)
            session.flush()
            account = create_account(session, game_account="salary-race", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
            day = date(2026, 11, 17)
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
            pool = session.scalar(select(Pool).where(Pool.code == "pool_01"))
            post_event(session, order.id, event_type="BUY", amount="1000", occurred_on=day, actor="pytest", pool_id=pool.id)
            post_event(session, order.id, event_type="SELL", amount="1500", occurred_on=day, actor="pytest", pool_id=pool.id)
            allocations = [{"user_id": person.id, "role": "OWNER", "allocation_rate": "60"}]
            set_allocations(session, order.id, items=allocations, actor="pytest")
            order_id, user_id, pool_id = order.id, person.id, pool.id
            session.commit()
        reached = Event()
        def rewrite(revision=None):
            with factory() as session:
                def on_sql(_conn, _cursor, statement, _params, _context, _many):
                    if "from orders" in statement.lower() and "for update" in statement.lower():
                        reached.set()
                event.listen(session.connection(), "before_cursor_execute", on_sql)
                set_allocations(session, order_id, items=allocations, actor="pytest", expected_revision=revision)

        # 两名编辑者从同一版本出发。等待订单锁的一方必须读到赢家的新版本。
        from app.business.profit_allocation.view import get_allocations_view
        from app.core.write_revision import write_revision
        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            revision = write_revision(get_allocations_view(first, order_id))
            set_allocations(first, order_id, expected_revision=revision, actor="first",
                            items=[{"user_id": user_id, "allocation_amount": "300"}])
            future = executor.submit(rewrite, revision)
            try:
                assert reached.wait(10)
                with pytest.raises(TimeoutError):
                    future.result(timeout=0.3)
            finally:
                first.commit()
            with pytest.raises(Conflict, match="分润配置"):
                future.result(timeout=10)
            reached.clear()

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            from app.finance.payroll.periods import payroll_period
            from app.finance.payroll.batches import calculate_batch
            start, end = payroll_period(first, day)
            month = start.isoformat()
            preview = calculate_batch(first, start, end)
            calculate_batch(first, start, end, actor="pytest", revision=preview["revision"])
            payday = date(2026, 12, 16)
            user = CurrentUser.build(id=user_id, username="payrollrace", roles=["ADMIN"])
            revision = period_commissions(first, month, employee_id=user_id)["items"][0]["revision"]
            pay(first, expected_revision=revision, month=month, user_id=user_id, pool_id=pool_id, occurred_on=payday,
                amount="100", note=None, actor="pytest", user=user)
            future = executor.submit(rewrite)
            try:
                assert reached.wait(10)
                with pytest.raises(TimeoutError):
                    future.result(timeout=0.3)
            finally:
                first.commit()
            with pytest.raises(Validation, match="锁定"):
                future.result(timeout=10)

        # 续发不再占用订单行锁，两笔同版本的余款仍只能成功一笔。
        with factory() as first, factory() as second:
            row, = period_commissions(first, month, employee_id=user_id)["items"]
            request = dict(month=month, user_id=user_id, pool_id=pool_id, occurred_on=payday,
                           amount="100", note=None, actor="pytest", user=user, expected_revision=row["revision"])
            assert pay(first, **request)["remaining"] == "100.00"
            assert second.scalar(select(Order.id).where(Order.id == order_id).with_for_update(nowait=True)) == order_id
            second.rollback()
            reached.clear()

            def repeat():
                with factory() as other:
                    def on_lock(_conn, _cursor, sql, _params, _context, _many):
                        if "pg_advisory_xact_lock(" in sql:
                            reached.set()
                    event.listen(other.connection(), "before_cursor_execute", on_lock)
                    pay(other, **request)

            with ThreadPoolExecutor(max_workers=1) as executor:
                future = executor.submit(repeat)
                try:
                    assert reached.wait(10)
                    with pytest.raises(TimeoutError):
                        future.result(timeout=0.3)
                finally:
                    first.commit()
                with pytest.raises(Conflict, match="工资明细"):
                    future.result(timeout=10)
            row, = period_commissions(second, month, employee_id=user_id)["items"]
            assert (row["paid"], row["remaining"]) == ("200.00", "100.00")
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()
