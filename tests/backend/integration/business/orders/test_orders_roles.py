"""ORDER-01 tests/backend/test_orders：订单、事件、现金流派生（A01 / A02 / A03）。"""
from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
pytestmark = pytest.mark.db
from sqlalchemy import select
from app.core.errors import Validation
from app.domain.foundation import AuditLog
from app.domain.parties import OrderCustomerRole
from app.domain.trade_models.account import Account
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.users import User
from app.business.orders.creation.create import create_order
from app.business.orders.creation.create_roles.roles import add_counterparty_role, add_customer_role
from app.business.orders.event_processing.events import post_event
from app.customers.profiles.customer_ops.status import set_customer_status
from app.customers.profiles.customer_ops.writes import create_customer
from app.customers.counterparty.counterparties import create_counterparty

TODAY = date(2026, 10, 4)
TODAY2 = date(2026, 10, 18)


def _account(seeded_db, *, game_account: str = "b4-acc", status: str = "WAITING") -> Account:
    acc = Account(
        game_account=game_account,
        pending_order_type="HS",
        status=status,
        stock_no="KU_B4_" + game_account[-4:].upper(),
        created_by="pytest",
        updated_by="pytest",
    )
    seeded_db.add(acc)
    seeded_db.commit()
    return acc

def _hs_order(seeded_db, *, account: Account | None = None) -> Order:
    return create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=TODAY, actor="pytest",
        account_id=account.id if account is not None else None,
    )

def _buy(seeded_db, order: Order, *, amount: str = "500", occurred: date = TODAY,
         pool_id: int = 1):
    return post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(amount),
        occurred_on=occurred, actor="pytest", pool_id=pool_id,
    )

def _sell(seeded_db, order: Order, *, amount: str = "800", occurred: date = TODAY2,
          pool_id: int = 1):
    return post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal(amount),
        occurred_on=occurred, actor="pytest", pool_id=pool_id,
    )


def test_add_customer_role_allows_valid_buyer(seeded_db):
    order = _hs_order(seeded_db)
    cust = create_customer(seeded_db, display_name="正常买家", actor="pytest")
    seeded_db.commit()
    result = add_customer_role(seeded_db, order.id, cust.id, "BUYER", actor="pytest")
    row = seeded_db.scalar(
        select(OrderCustomerRole).where(
            OrderCustomerRole.order_id == order.id,
            OrderCustomerRole.customer_id == cust.id,
            OrderCustomerRole.role == "BUYER",
        )
    )
    assert result.id == order.id
    assert row is not None
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == order.order_no))
    assert audit is not None
    assert audit.actor == "pytest"
    assert audit.after_json == {"entity_type": "customer", "entity_id": cust.id, "role": "BUYER"}
    add_customer_role(seeded_db, order.id, cust.id, "BUYER", actor="pytest")
    assert len(seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == order.order_no)).all()) == 1
    pickup = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
    peer = create_counterparty(seeded_db, display_name="同行", type="PEER", actor="pytest")
    add_counterparty_role(seeded_db, pickup.id, peer.id, "PEER", actor="pytest")
    peer_audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == pickup.order_no))
    assert peer_audit.after_json == {"entity_type": "counterparty", "entity_id": peer.id, "role": "PEER"}


@pytest.mark.parametrize("kind", ["customer", "counterparty"])
def test_concurrent_participant_add_is_idempotent(v1_engine, kind):
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
    from threading import Event
    from uuid import uuid4
    from sqlalchemy import create_engine, event, func
    from sqlalchemy.orm import sessionmaker
    from app.domain.base import Base
    from app.domain.parties import OrderCounterpartyRole
    from app.settings.field_definitions.seeds import seed_foundation

    name = f"heijin_participant_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    engine = None
    try:
        with admin.connect() as connection:
            connection.exec_driver_sql(f'CREATE DATABASE "{name}"')
        engine = create_engine(v1_engine.url.set(database=name), pool_size=4)
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            session.add(User(username="pytest", display_name="测试", password_hash="unused", role="ADMIN"))
            session.flush()
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest")
            party = (create_customer(session, display_name="并发客户", actor="pytest") if kind == "customer"
                     else create_counterparty(session, display_name="并发同行", type="PEER", actor="pytest"))
            order_id, order_no, party_id, party_no = order.id, order.order_no, party.id, party.counterparty_no if kind == "counterparty" else party.customer_no
            session.commit()
        model = OrderCustomerRole if kind == "customer" else OrderCounterpartyRole
        add = add_customer_role if kind == "customer" else add_counterparty_role
        role = "BUYER" if kind == "customer" else "PEER"
        reached = Event()

        def concurrent_add():
            with factory() as session:
                def observe(_conn, _cursor, statement, _params, _context, _many):
                    if statement.lower().lstrip().startswith("insert into " + model.__tablename__):
                        reached.set()
                event.listen(session.connection(), "before_cursor_execute", observe)
                add(session, order_id, party_id, role, actor="second")
                session.commit()

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            add(first, order_id, party_id, role, actor="first")
            future = executor.submit(concurrent_add)
            assert reached.wait(10), "并发请求未到达关系写入"
            first.commit()
            future.result(timeout=10)
        with factory() as session:
            assert session.scalar(select(func.count()).select_from(model).where(model.order_id == order_id)) == 1
            audits = session.scalars(select(AuditLog).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == order_no)).all()
            assert len(audits) == 1 and audits[0].actor == "first"
        if kind == "counterparty":
            from app.customers.counterparty.counterparties import set_counterparty_status
            checking = Event()

            def add_during_disable():
                with factory() as session:
                    def observe_check(_conn, _cursor, statement, _params, _context, _many):
                        if "from counterparties" in statement.lower():
                            checking.set()
                    event.listen(session.connection(), "before_cursor_execute", observe_check)
                    add(session, order_id, party_id, role, actor="second")
                    session.commit()

            with factory() as disabling, ThreadPoolExecutor(max_workers=1) as executor:
                set_counterparty_status(disabling, party_id, False, actor="first")
                future = executor.submit(add_during_disable)
                assert checking.wait(10), "并发请求未到达合作方校验"
                with pytest.raises(FutureTimeout):
                    future.result(timeout=0.5)
                disabling.commit()
                with pytest.raises(Validation, match="已拉黑"):
                    future.result(timeout=10)

            changing = Event()

            def disable_again():
                with factory() as session:
                    def observe_change(_conn, _cursor, statement, _params, _context, _many):
                        if "from counterparties" in statement.lower():
                            changing.set()
                    event.listen(session.connection(), "before_cursor_execute", observe_change)
                    set_counterparty_status(session, party_id, False, actor="second")
                    session.commit()

            with factory() as enabling, ThreadPoolExecutor(max_workers=1) as executor:
                set_counterparty_status(enabling, party_id, True, actor="first")
                future = executor.submit(disable_again)
                assert changing.wait(10), "并发请求未到达合作方状态读取"
                with pytest.raises(FutureTimeout):
                    future.result(timeout=0.5)
                enabling.commit()
                future.result(timeout=10)
            with factory() as session:
                from app.customers.counterparty.counterparties import get_counterparty
                assert get_counterparty(session, party_id).status == "DISABLED"
                status_audits = session.scalars(select(AuditLog).where(AuditLog.entity_type == "counterparty", AuditLog.entity_id == party_no).order_by(AuditLog.id)).all()
                assert status_audits[-1].before_json == {"status": "ACTIVE"}
                assert status_audits[-1].after_json == {"status": "DISABLED"}
            from app.customers.counterparty.counterparties import update_counterparty

            # 上一轮并发以拉黑结束，先验证只读，再恢复可编辑状态测试并发更名。
            with factory() as session:
                with pytest.raises(Validation, match="已拉黑"):
                    update_counterparty(session, party_id, display_name="禁止修改", actor="first")
                session.rollback()
                set_counterparty_status(session, party_id, True, actor="first")
                session.commit()
            editing = Event()

            def restore_name():
                with factory() as session:
                    def observe_edit(_conn, _cursor, statement, _params, _context, _many):
                        if "from counterparties" in statement.lower():
                            editing.set()
                    event.listen(session.connection(), "before_cursor_execute", observe_edit)
                    update_counterparty(session, party_id, display_name="并发同行", actor="second")
                    session.commit()

            with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
                update_counterparty(first, party_id, display_name="新名称", actor="first")
                future = executor.submit(restore_name)
                assert editing.wait(10), "并发请求未到达合作方资料读取"
                with pytest.raises(FutureTimeout):
                    future.result(timeout=0.5)
                first.commit()
                future.result(timeout=10)
            with factory() as session:
                assert get_counterparty(session, party_id).display_name == "并发同行"
                audit = session.scalars(select(AuditLog).where(AuditLog.entity_type == "counterparty", AuditLog.entity_id == party_no).order_by(AuditLog.id.desc())).first()
                assert audit.before_json["display_name"] == "新名称"
    finally:
        if engine is not None:
            engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
        admin.dispose()

@pytest.mark.parametrize(
    ("order_type", "role", "disabled", "message"),
    [
        ("HS", "BUYER", True, "不可作为新订单参与方"),
        ("HS", "NOT_A_ROLE", False, "客户角色必须为"),
        ("TH", "SELLER", False, "不允许客户角色"),
    ],
)
def test_invalid_customer_assignment_leaves_no_order_role(seeded_db, order_type, role, disabled, message):
    order = _hs_order(seeded_db) if order_type == "HS" else create_order(
        seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=TODAY, actor="pytest",
    )
    cust = create_customer(seeded_db, display_name="追挂客户", actor="pytest")
    if disabled:
        set_customer_status(seeded_db, cust.id, "DISABLED", actor="pytest")
    seeded_db.commit()
    with pytest.raises(Validation, match=message):
        add_customer_role(seeded_db, order.id, cust.id, role, actor="pytest")
    assert seeded_db.scalar(select(OrderCustomerRole).where(
        OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == cust.id,
    )) is None


def test_retired_order_type_cannot_gain_participants(seeded_db):
    order = Order(order_no="TB0001", order_type="TB", trade_date=TODAY, created_by="pytest", updated_by="pytest")
    seeded_db.add(order)
    seeded_db.flush()
    customer = create_customer(seeded_db, display_name="买家", actor="pytest")
    peer = create_counterparty(seeded_db, display_name="同行", type="PEER", actor="pytest")

    with pytest.raises(Validation, match="不允许客户角色"):
        add_customer_role(seeded_db, order.id, customer.id, "BUYER", actor="pytest")
    with pytest.raises(Validation, match="不允许合作方角色"):
        add_counterparty_role(seeded_db, order.id, peer.id, "PEER", actor="pytest")


def test_deliver_sell_rejects_void_account(seeded_db):
    """DELIVER 不得把 VOID 终态账号直接改回 SOLD（复活）。"""
    acc = _account(seeded_db, game_account="b4-void", status="WAITING")
    order = _hs_order(seeded_db, account=acc)
    seeded_db.commit()
    _buy(seeded_db, order)
    seeded_db.commit()
    # 先登记 SELL（账号 WAITING→SOLD），随后账号因其它原因作废。
    _sell(seeded_db, order)
    acc.status = "VOID"
    seeded_db.commit()
    with pytest.raises(Validation, match="已作废"):
        post_event(
            seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY2,
            actor="pytest", note="换绑凭证",
        )

def test_deliver_sell_uses_state_machine_for_non_sold_account(seeded_db):
    """异常数据（SELL 已登记但账号仍 WAITING）交付时必须走状态机收敛到 SOLD。"""
    acc = _account(seeded_db, game_account="b4-wait", status="WAITING")
    order = _hs_order(seeded_db, account=acc)
    seeded_db.commit()
    _buy(seeded_db, order)
    _sell(seeded_db, order)
    # 模拟账号状态未随 SELL 同步的异常数据。
    acc.status = "WAITING"
    seeded_db.commit()
    post_event(
        seeded_db, order.id, event_type="DELIVER", occurred_on=TODAY2,
        actor="pytest", note="换绑凭证",
    )
    seeded_db.refresh(acc)
    assert acc.status == "SOLD"

def test_reopen_buy_allows_second_sell_closed_loop(seeded_db):
    """COMPLETED → 重开 BUY → ACTIVE → 再次 SELL 必须闭环，不再被「一次 SELL」卡死。"""
    acc = _account(seeded_db, game_account="b4-reopen")
    order = _hs_order(seeded_db, account=acc)
    seeded_db.commit()
    _buy(seeded_db, order, occurred=TODAY)
    _sell(seeded_db, order, occurred=TODAY2)
    seeded_db.refresh(order)
    assert order.status == "COMPLETED"

    # 重开 BUY：COMPLETED → ACTIVE，账号 SOLD → WAITING。
    post_event(
        seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("450"),
        occurred_on=date(2026, 10, 20), actor="pytest",
    )
    seeded_db.refresh(order)
    seeded_db.refresh(acc)
    assert order.status == "ACTIVE"
    assert acc.status == "WAITING"

    # 再次 SELL：应放行并回到 COMPLETED。
    post_event(
        seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("700"),
        occurred_on=date(2026, 10, 22), actor="pytest", portion="PROFIT",
    )
    seeded_db.refresh(order)
    seeded_db.refresh(acc)
    assert order.status == "COMPLETED"
    assert acc.status == "SOLD"
    sells = seeded_db.scalars(
        select(OrderEvent).where(
            OrderEvent.order_id == order.id,
            OrderEvent.event_type == "SELL", OrderEvent.is_posted.is_(True),
        )
    ).all()
    assert len(sells) == 2

@pytest.mark.parametrize("edit_old", [False, True])
def test_reopen_buy_inventory_clock_tracks_current_intake(seeded_db, seeded_client, headers, edit_old):
    from integration.shared.execution_snapshot import event_original

    acc = _account(seeded_db, game_account="current-buy-clock")
    order = _hs_order(seeded_db, account=acc)
    old, _ = _buy(seeded_db, order)
    _sell(seeded_db, order, occurred=TODAY2)
    current, _ = _buy(seeded_db, order, occurred=date(2026, 11, 1))
    seeded_db.commit()
    if edit_old:
        saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
            "id": old.id, "expected_amount": "500", "amount": "500", "occurred_at": "2026-10-02T15:00:00",
            "expected": event_original(seeded_db, old.id, "occurred_at"),
        }]})
        assert saved.status_code == 200, saved.text
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()
    rows = {row["event_id"]: row["occurred_at"] for row in detail["detail_view"]["execution_rows"]}
    if edit_old:
        assert rows[old.id] == "2026-10-02T15:00:00"
    assert rows[current.id].startswith("2026-11-01")
    assert detail["account"]["inventory_entry_at"] == rows[current.id]


def test_second_sell_without_reopen_buy_still_rejected(seeded_db):
    """订单异常回到 ACTIVE、但没有新增 BUY 时，重复 SELL 仍须被拦截。"""
    acc = _account(seeded_db, game_account="b4-dupsell")
    order = _hs_order(seeded_db, account=acc)
    seeded_db.commit()
    _buy(seeded_db, order, occurred=TODAY)
    _sell(seeded_db, order, occurred=TODAY2)
    # 手动把订单拉回 ACTIVE（不带新的 BUY 事件），模拟异常态。
    order.status = "ACTIVE"
    acc.status = "WAITING"
    seeded_db.commit()
    with pytest.raises(Validation, match="重开 BUY"):
        post_event(
            seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("700"),
            occurred_on=date(2026, 10, 22), actor="pytest", portion="PROFIT",
        )
