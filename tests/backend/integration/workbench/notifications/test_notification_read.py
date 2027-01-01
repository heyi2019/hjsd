"""API-01 已读权限、幂等与并发定位。"""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Event

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

from app.business.orders.creation.create import create_order
from app.core.security import CurrentUser
from app.domain.users import User
from app.workbench.notifications import service as notification_service

from integration.workbench.notifications.notification_data import _make_unread

pytestmark = pytest.mark.db


def test_batch_read_marks_only_owned_notifications_and_is_idempotent(seeded_client, seeded_db):
    first = _make_unread(seeded_db, recipient_user_id=1, entity_id="first")
    second = _make_unread(seeded_db, recipient_user_id=1, entity_id="second")
    other = _make_unread(seeded_db, recipient_user_id=2, entity_id="other")
    assert first.read_at is None and second.read_at is None
    # 接口先过滤不可见编号，服务直接收到未知编号时也应忽略。
    assert notification_service.mark_read_batch(seeded_db, [999999], recipient_user_id=2, actor="pytest") == []
    missing = seeded_client.post(
        "/api/notifications/read", json={"ids": [999999], "category": "latest"},
        headers={"X-Dev-User": "admin"},
    )
    assert missing.status_code == 200, missing.text
    assert missing.json()["read_ids"] == []
    payload = {"ids": [first.id, second.id, other.id, 999999], "category": "latest"}
    response = seeded_client.post("/api/notifications/read", json=payload, headers={"X-Dev-User": "admin"})
    assert response.status_code == 200, response.text
    assert set(response.json()["read_ids"]) == {first.id, second.id}
    seeded_db.refresh(first)
    seeded_db.refresh(second)
    seeded_db.refresh(other)
    assert first.read_at is not None and second.read_at is not None
    assert other.read_at is None
    initial_read_at = first.read_at
    repeat = seeded_client.post("/api/notifications/read", json=payload, headers={"X-Dev-User": "admin"})
    assert repeat.status_code == 200, repeat.text
    assert set(repeat.json()["read_ids"]) == {first.id, second.id}
    seeded_db.refresh(first)
    assert first.read_at == initial_read_at
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]})
    older = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    newer = _make_unread(seeded_db, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
    notification_service.mark_read_batch(seeded_db, [older.id], recipient_user_id=1, actor="pytest")
    positioned = seeded_client.post("/api/notifications/read", json={"ids": [newer.id], "category": "sale"}, headers={"X-Dev-User": "admin"})
    assert positioned.json()["next_read_id"] == older.id
    assert positioned.json()["read_at"]


def test_concurrent_read_returns_position_after_previous_commit(v1_engine):
    from time import monotonic, sleep
    from uuid import uuid4
    from sqlalchemy import create_engine, text
    from app.domain.base import Base
    from app.settings.field_definitions.seeds import seed_foundation
    from app.workbench.notifications.router import mark_notifications_read
    from app.workbench.notifications.schemas import NotificationReadRequest

    schema = f"notification_read_{uuid4().hex[:12]}"
    with v1_engine.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(v1_engine.url, connect_args={"options": f"-c search_path={schema},public"})
    try:
        Base.metadata.create_all(engine, checkfirst=False)
        with Session(engine, autoflush=False) as setup:
            seed_foundation(setup, actor="pytest", include_example_data=True)
            setup.add(User(id=1, username="admin", display_name="admin", password_hash="test", role="ADMIN", owner_scope="ALL"))
            setup.flush()
            order = create_order(setup, order_type="HS", trade_date=date(2026, 10, 4), actor="pytest", form_extra={"business_responsible_ids": [1]})
            older = _make_unread(setup, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
            newer = _make_unread(setup, recipient_user_id=1, notification_type="PROFIT_PENDING", entity_type="order", entity_id=order.order_no)
            older_id, newer_id = older.id, newer.id
            setup.commit()

        user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
        reached = Event()
        worker_pid = []

        def read_newer():
            with Session(engine) as session:
                connection = session.connection()
                worker_pid.append(connection.exec_driver_sql("select pg_backend_pid()").scalar_one())
                def before(_conn, _cursor, statement, _params, _context, _many):
                    if "for update" in statement.lower() and "users" in statement.lower():
                        reached.set()
                event.listen(connection, "before_cursor_execute", before)
                result = mark_notifications_read(NotificationReadRequest(ids=[newer_id], category="sale"), db=session, user=user)
                session.commit()
                return result

        with Session(engine) as first, ThreadPoolExecutor(max_workers=1) as executor:
            try:
                assert first.scalar(select(User.id).where(User.id == user.id).with_for_update()) == user.id
                pending = executor.submit(read_newer)
                assert reached.wait(10), "并发读取没有尝试获取接收人锁"
                deadline = monotonic() + 10
                with engine.connect() as observer:
                    while monotonic() < deadline:
                        blocked = observer.scalar(text("select cardinality(pg_blocking_pids(:pid))"), {"pid": worker_pid[0]})
                        if blocked:
                            break
                        assert not pending.done(), "并发读取未等待接收人锁"
                        sleep(0.01)
                    else:
                        pytest.fail("没有观察到并发读取等待接收人锁")
                mark_notifications_read(NotificationReadRequest(ids=[older_id], category="sale"), db=first, user=user)
                first.commit()
                result = pending.result(timeout=10)
                assert result.read_ids == [newer_id] and result.next_read_id == older_id
            finally:
                first.rollback()
    finally:
        engine.dispose()
        with v1_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
