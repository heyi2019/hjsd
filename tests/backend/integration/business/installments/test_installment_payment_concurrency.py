"""INSTALLMENT-03 分期资金及处置并发操作保持一致。"""

from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import date
from decimal import Decimal
from threading import Event
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, event, select, text
from sqlalchemy.orm import sessionmaker

from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.core.errors import AppError, Validation
from app.domain.base import Base
from app.domain.trade_models.cashflow import Cashflow
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import OrderEvent
from app.domain.users import User
from app.business.installments.creation.create import create_installment
from app.business.installments.dispositions.delivery import deliver
from app.business.installments.dispositions.cancel import cancel_installment
from app.business.installments.repayments.pay import pay
from app.business.installments.repayments.waive import waive_schedule
from app.business.installments.dispositions.default import mark_default
from app.business.installments.dispositions.recovery import recover_account
from app.settings.field_definitions.seeds import seed_foundation

pytestmark = pytest.mark.db


def _locks_order(statement: str) -> bool:
    # 分期写入先取得订单行锁，第二个事务在这里等待，尚未进入合约锁。
    sql = " ".join(statement.lower().split())
    return "from orders " in sql and "for update" in sql


@pytest.fixture
def installment_sessions(v1_engine):
    """每个并发场景使用独立数据库，在线程之间共享会话工厂。"""
    database = f"heijin_installment_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, autoflush=False)
        yield factory
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()


def test_concurrent_installment_termination_refunds_only_once(installment_sessions):
    from app.core.errors import Conflict

    factory = installment_sessions
    with factory() as session:
        seed_foundation(session, actor="pytest", include_example_data=True)
        session.add(User(username="pytest", display_name="测试", password_hash="test", role="ADMIN", owner_scope="ALL", pool_ids=[], team_ids=[], is_active=True))
        session.flush()
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        pay(session, contract.id, amount=Decimal("50"), paid_on=date(2026, 11, 1), period_no=1, actor="pytest", pool_id=1)
        contract_id, contract_no = contract.id, contract.inst_no
        session.commit()
    waiting = Event()
    payload = dict(cancelled_on=date(2026, 11, 1), reason="取消", actor="pytest",
                   refund_amount=Decimal("30"), refund_pool_id=1)
    def complete_again():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _many):
                if _locks_order(statement):
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            cancel_installment(session, contract_id, **payload)
            session.commit()
    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        cancel_installment(first, contract_id, **payload)
        future = executor.submit(complete_again)
        assert waiting.wait(10)
        assert not future.done()
        first.commit()
        with pytest.raises(Conflict):
            future.result(timeout=10)
    with factory() as session:
        flows = session.execute(select(Cashflow.amount).where(Cashflow.source_id == contract_no, Cashflow.category == "REFUND")).all()
        assert flows == [(Decimal("30"),)]


def test_concurrent_operator_edits_record_the_serialized_previous_value(installment_sessions):
    from app.business.installments.routers.operation_operators_router import update_installment_operation_operators
    from app.business.installments.schemas.operations import OperationOperatorsUpdateIn
    from app.core.security import DEV_USERS
    from app.domain.foundation import AuditLog, BusinessOperationOperator

    factory = installment_sessions
    with factory() as session:
        seed_foundation(session, actor="pytest", include_example_data=True)
        users = [User(username=name, display_name=name, password_hash="test", role="ADMIN",
                      owner_scope="ALL", pool_ids=[], team_ids=[], is_active=True)
                 for name in ("pytest", "first", "second")]
        session.add_all(users)
        session.flush()
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE",
                                      principal="100", down_payment="0", periods=1,
                                      per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id, contract_no = contract.id, contract.inst_no
        original_id, first_id, second_id = [user.id for user in users]
        session.commit()
    waiting = Event()

    def second_update():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _many):
                if _locks_order(statement):
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            update_installment_operation_operators(
                contract_id, "CREATE", OperationOperatorsUpdateIn(operator_user_ids=[second_id]),
                db=session, user=DEV_USERS["admin"],
            )
            session.commit()

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        update_installment_operation_operators(
            contract_id, "CREATE", OperationOperatorsUpdateIn(operator_user_ids=[first_id]),
            db=first, user=DEV_USERS["admin"],
        )
        future = executor.submit(second_update)
        assert waiting.wait(10)
        assert not future.done()
        first.commit()
        future.result(timeout=10)
    with factory() as session:
        operation = session.scalar(select(BusinessOperationOperator).where(
            BusinessOperationOperator.entity_type == "installment",
            BusinessOperationOperator.entity_id == contract_no,
            BusinessOperationOperator.operation_key == "CREATE",
        ))
        audit = session.scalars(select(AuditLog).where(
            AuditLog.entity_type == "installment_operation_operators",
            AuditLog.entity_id == f"{contract_no}:CREATE",
        ).order_by(AuditLog.id)).all()
        assert operation.operator_user_ids == [second_id]
        assert [(row.before_json["operator_user_ids"], row.after_json["operator_user_ids"]) for row in audit] == [
            ([original_id], [first_id]), ([first_id], [second_id]),
        ]


def test_delivery_waits_for_concurrent_final_payment(installment_sessions):
    factory = installment_sessions
    with factory() as session:
        seed_foundation(session, actor="pytest", include_example_data=True)
        session.add(User(username="pytest", display_name="pytest", password_hash="test", role="ADMIN", owner_scope="ALL", pool_ids=[], team_ids=[], is_active=True))
        session.flush()
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    reading = Event()

    def deliver_after_payment():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _many):
                if "select" in statement.lower() and "installments" in statement.lower():
                    reading.set()
            event.listen(connection, "before_cursor_execute", observe)
            deliver(session, contract_id, delivered_on=date(2026, 11, 2), note="交付凭证", actor="pytest")
            session.commit()

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        pay(first, contract_id, pool_id=1, amount="100", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        future = executor.submit(deliver_after_payment)
        try:
            assert reading.wait(10)
            with pytest.raises(TimeoutError):
                future.result(timeout=1)
        finally:
            first.commit()
        future.result(timeout=10)
    with factory() as session:
        assert session.get(Installment, contract_id).status == "DELIVERED"


def test_concurrent_deliveries_create_one_event(installment_sessions):
    factory = installment_sessions
    with factory() as session:
        seed_foundation(session, actor="pytest", include_example_data=True)
        session.add(User(username="pytest", display_name="pytest", password_hash="test", role="ADMIN", owner_scope="ALL", pool_ids=[], team_ids=[], is_active=True))
        session.flush()
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id, order_id = contract.id, order.id
        pay(session, contract_id, pool_id=1, amount="100", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        session.commit()
    waiting = Event()

    def second_delivery():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _many):
                if _locks_order(statement):
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            try:
                deliver(session, contract_id, delivered_on=date(2026, 11, 2), note="重复交付", actor="pytest")
                session.commit()
                return "accepted"
            except AppError:
                session.rollback()
                return "rejected"

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        deliver(first, contract_id, delivered_on=date(2026, 11, 2), note="交付凭证", actor="pytest")
        future = executor.submit(second_delivery)
        try:
            assert waiting.wait(10)
            assert not future.done()
        finally:
            first.commit()
        assert future.result(timeout=10) == "rejected"
    with factory() as session:
        assert session.get(Installment, contract_id).status == "DELIVERED"
        events = session.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "DELIVER")).all()
        assert len(events) == 1


def test_installment_payment_and_cancellation_are_serialized(installment_sessions):
    factory = installment_sessions
    with factory() as session:
        seed_foundation(session, actor="pytest", include_example_data=True)
        session.add(User(username="pytest", display_name="pytest", password_hash="test", role="ADMIN", owner_scope="ALL", pool_ids=[], team_ids=[], is_active=True))
        session.flush()
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    waiting = Event()
    errors = []
    payment_amount = "100"

    def second_payment():
        with factory() as session:
            session.get(Installment, contract_id)
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
                sql = statement.lower()
                if _locks_order(statement) or ("update document_sequences" in sql):
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            try:
                pay(session, contract_id, pool_id=1, amount=payment_amount, paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
                session.commit()
                return "accepted"
            except AppError as exc:
                errors.append(str(exc))
                session.rollback()
                return "rejected"

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        pay(first, contract_id, pool_id=1, amount="100", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        future = executor.submit(second_payment)
        assert waiting.wait(10)
        first.commit()
        assert future.result(timeout=10) == "rejected"
    with factory() as session:
        contract = session.get(Installment, contract_id)
        flows = session.scalars(select(Cashflow).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)).all()
        assert len(flows) == 1 and contract.paid_amount == 100

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    waiting.clear()
    with ThreadPoolExecutor(max_workers=1) as executor, factory() as cancelling:
        cancel_installment(cancelling, contract_id, cancelled_on=date(2026, 11, 2), actor="pytest", reason="取消交易", refund_amount=Decimal("0"), refund_pool_id=None)
        future = executor.submit(second_payment)
        assert waiting.wait(10)
        cancelling.commit()
        assert future.result(timeout=10) == "rejected"
    with factory() as session:
        contract = session.get(Installment, contract_id)
        flows = session.scalars(select(Cashflow).where(Cashflow.source_type == "INSTALLMENT", Cashflow.source_id == contract.inst_no)).all()
        assert contract.status == "CANCELLED" and not flows

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    waiting.clear()

    def cancel_after_payment():
        with factory() as session:
            session.get(Installment, contract_id)
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
                sql = statement.lower()
                if _locks_order(statement) or "update installments" in sql or "update orders" in sql:
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            result = cancel_installment(session, contract_id, cancelled_on=date(2026, 11, 2), actor="pytest", reason="取消交易", refund_amount=Decimal("50"), refund_pool_id=1)
            session.commit()
            return result["refund_amount"]

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        pay(first, contract_id, pool_id=1, amount="50", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        future = executor.submit(cancel_after_payment)
        assert waiting.wait(10)
        first.commit()
        assert future.result(timeout=10) == 50

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    waiting.clear()

    def waive_after_payment():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
                sql = statement.lower()
                if _locks_order(statement) or "update installment_schedules" in sql:
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            try:
                waive_schedule(session, contract_id, period_no=1, amount="60", waived_on=date(2026, 11, 2), actor="pytest", reason="减免")
                session.commit()
                return "accepted"
            except AppError:
                session.rollback()
                return "rejected"

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        pay(first, contract_id, pool_id=1, amount="50", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        future = executor.submit(waive_after_payment)
        assert waiting.wait(10)
        first.commit()
        assert future.result(timeout=10) == "rejected"

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest", account_snapshot={"game_account": "concurrent-recovery", "game_type": "王者荣耀"})
        post_event(session, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="STOCK_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract.status = "OVERDUE"
        contract_id = contract.id
        session.commit()
    waiting.clear()

    def recover_after_payment():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
                sql = statement.lower()
                if _locks_order(statement) or "update installments" in sql or "update accounts" in sql:
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            recover_account(session, contract_id, occurred_on=date(2026, 11, 2), actor="pytest", note="违约回收", recovery_cost=0)
            amount = session.get(Installment, contract_id).bad_debt_amount
            session.commit()
            return amount

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        pay(first, contract_id, pool_id=1, amount="50", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        future = executor.submit(recover_after_payment)
        assert waiting.wait(10)
        first.commit()
        assert future.result(timeout=10) == 50

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 11, 1), actor="pytest", account_snapshot={"game_account": "recovered-no-payment", "game_type": "王者荣耀"})
        post_event(session, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="STOCK_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract.status = "OVERDUE"
        contract_id = contract.id
        session.commit()
    waiting.clear()
    payment_amount = "50"
    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        recover_account(first, contract_id, occurred_on=date(2026, 11, 2), actor="pytest", note="违约回收", recovery_cost=0)
        future = executor.submit(second_payment)
        assert waiting.wait(10)
        first.commit()
        assert future.result(timeout=10) == "rejected"
        assert "不可收款" in errors[-1]
    with factory() as session:
        contract = session.get(Installment, contract_id)
        assert contract.status == "CLOSED" and contract.paid_amount == 0 and contract.bad_debt_amount == 100

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    waiting.clear()

    def default_after_payment():
        with factory() as session:
            connection = session.connection()
            def observe(_conn, _cursor, statement, _parameters, _context, _executemany):
                sql = statement.lower()
                if _locks_order(sql):
                    waiting.set()
            event.listen(connection, "before_cursor_execute", observe)
            with pytest.raises(Validation, match="不能登记违约"):
                mark_default(session, contract_id, actor="pytest", reason="逾期未还")

    with ThreadPoolExecutor(max_workers=1) as executor, factory() as first:
        pay(first, contract_id, pool_id=1, amount="100", paid_on=date(2026, 11, 2), period_no=1, actor="pytest")
        future = executor.submit(default_after_payment)
        assert waiting.wait(10)
        first.commit()
        future.result(timeout=10)
    with factory() as session:
        contract = session.get(Installment, contract_id)
        assert contract.status == "SETTLED" and contract.paid_amount == 100

    with factory() as session:
        order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 1), actor="pytest")
        contract = create_installment(session, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0", periods=1, per_period="100", first_due_on=date(2026, 11, 1), actor="pytest")
        contract_id = contract.id
        session.commit()
    waiting.clear()
    payment_amount = "100"
    with ThreadPoolExecutor(max_workers=1) as executor, factory() as marking:
        mark_default(marking, contract_id, actor="pytest", reason="逾期未还")
        future = executor.submit(second_payment)
        assert waiting.wait(10)
        marking.commit()
        assert future.result(timeout=10) == "accepted"
    with factory() as session:
        contract = session.get(Installment, contract_id)
        assert contract.status == "DEFAULTED" and contract.paid_amount == 100


def test_waiting_installment_action_rechecks_handover_after_order_lock(seeded_db):
    from app.business.installments.queries.contract_access import get_installment
    from app.core.errors import NotFound
    from app.core.security import CurrentUser

    day = date(2026, 11, 1)
    order = create_order(seeded_db, order_type="TH", trade_date=day, actor="pytest", form_extra={"business_responsible_ids": [2]})
    contract = create_installment(seeded_db, order_id=order.id, contract_type="PICKUP_SALE", principal="100",
                                  down_payment="0", periods=1, per_period="100", first_due_on=day, actor="pytest")
    viewer = CurrentUser.build(id=2, username="seeduser2", roles=["OPERATOR"], owner_scope="SELF")
    connection = seeded_db.connection()

    def handover(conn, _cursor, statement, _params, _ctx, _many):
        if _locks_order(statement):
            conn.execute(text("UPDATE orders SET form_extra = jsonb_build_object('business_responsible_ids', jsonb_build_array(3)) WHERE id = :id"), {"id": order.id})

    event.listen(connection, "before_cursor_execute", handover)
    try:
        with pytest.raises(NotFound):
            get_installment(seeded_db, contract.id, viewer, for_update=True)
    finally:
        event.remove(connection, "before_cursor_execute", handover)


def test_two_collectors_rescheduling_same_promise_only_transfer_once(installment_sessions):
    from datetime import timedelta
    from threading import Barrier
    from app.business.installments.schemas.followups import FollowupIn
    from app.business.installments.collections.registration import add_followup, history
    from app.core.errors import Conflict
    from app.core.security import CurrentUser
    from app.core.time import now_second
    from app.shared.audit import record_audit

    factory = installment_sessions
    today = now_second().date()
    with factory() as db:
        seed_foundation(db, actor="pytest", include_example_data=True)
        staff = []
        for name in ("collector1", "collector2"):
            account = User(username=name, display_name=name, password_hash="test", role="ADMIN",
                           owner_scope="ALL", pool_ids=[], team_ids=[], is_active=True)
            db.add(account)
            db.flush()
            staff.append(CurrentUser(id=account.id, username=name, owner_scope="ALL",
                                     permissions=frozenset({"installment.read", "installment.pay"})))
        order = create_order(db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=today, actor="collector1")
        contract_id = create_installment(db, order_id=order.id, contract_type="PICKUP_SALE", principal="100", down_payment="0",
                                         periods=1, per_period="100", first_due_on=today, actor="collector1").id
        source_id = record_audit(db, action="INSTALLMENT_FOLLOWUP", entity_type="installment_followup",
                                 entity_id=contract_id, actor=staff[0].username, after={
                                     "result": "承诺还款", "employee": staff[0].username, "user_id": staff[0].id,
                                     "promised_on": (today - timedelta(days=1)).isoformat(),
                                     "promised_amount": "100.00", "note": "首笔", "next_at": None,
                                 }).id
        db.commit()
    start = Barrier(2)

    def renew(user):
        with factory() as db:
            data = FollowupIn(result="承诺还款", promised_on=today, promised_amount=Decimal("100.00"),
                              previous_id=source_id, rescheduled_from=source_id, note="约期")
            start.wait(timeout=10)
            try:
                add_followup(contract_id, data, db, user, str(uuid4()))
                db.commit()
                return "saved"
            except Conflict:
                db.rollback()
                return "stale"

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(renew, staff)) == ["saved", "stale"]
    with factory() as db:
        rows = history(contract_id, db, staff[0])
        assert [row.fulfillment.status for row in rows] == ["待履约", "已重新约期"]
        assert sum(row.fulfillment.remaining for row in rows) == Decimal("100.00")


def test_schedule_replay_after_handover(seeded_db):
    """重复延期等待回执期间订单已交接，原负责人不能再读取快照。"""
    from app.business.installments.schemas.operations import ScheduleExtendIn
    from app.business.installments.routers.schedules_router import _change_schedule
    from app.core.errors import NotFound
    from app.core.security import CurrentUser

    day = date(2026, 11, 1)
    order = create_order(seeded_db, order_type="TH", trade_date=day, actor="pytest", form_extra={"business_responsible_ids": [2]})
    item = create_installment(seeded_db, order_id=order.id, contract_type="PICKUP_SALE", principal="100",
                              down_payment="0", periods=1, per_period="100", first_due_on=day, actor="pytest")
    viewer = CurrentUser.build(id=2, username="seeduser2", roles=["OPERATOR"], owner_scope="SELF")
    args = (item.id, 1, ScheduleExtendIn(new_due_on=date(2026, 11, 3), reason="协商延期"), seeded_db, viewer, "retry")
    _change_schedule(*args)
    seeded_db.flush()
    connection = seeded_db.connection()

    def handover(conn, _cursor, statement, _params, _ctx, _many):
        if "insert into idempotency" in statement.lower():
            conn.execute(text("UPDATE orders SET form_extra = jsonb_build_object('business_responsible_ids', jsonb_build_array(3)) WHERE id = :id"), {"id": order.id})

    event.listen(connection, "before_cursor_execute", handover)
    try:
        with pytest.raises(NotFound):
            _change_schedule(*args)
    finally:
        event.remove(connection, "before_cursor_execute", handover)
