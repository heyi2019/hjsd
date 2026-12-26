"""NOTIFY-02 逾期合约按权限和提醒设置生成通知。"""
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from app.business.orders.creation.create import create_order
from app.core.security import CurrentUser
from app.core.tokens import build_access_token
from app.domain.notifications import Notification
from app.domain.options import OptionSet
from app.domain.trade_models.installment import Installment, InstallmentSchedule

TODAY = date(2026, 11, 22)


def _user(uid=1, *, role="OPERATOR"):
    return CurrentUser.build(id=uid, username=f"seeduser{uid}", roles=[role], owner_scope="SELF")


def _schedule(db, n, *, owner=1, due=TODAY - timedelta(days=1), received="0", waived="0", kind="STOCK_SALE", status="PENDING"):
    order = create_order(db, order_type="TH", trade_date=TODAY, owner_id=owner, actor="pytest")
    contract = Installment(inst_no=f"INST-OVERDUE-{n}", order_id=order.id, contract_type=kind,
        principal=100, down_payment=0, periods=1, per_period=100, status=status,
        created_by="pytest", updated_by="pytest")
    db.add(contract)
    db.flush()
    schedule = InstallmentSchedule(installment_id=contract.id, period_no=1, due_on=due,
        due_amount=100, received_amount=Decimal(received), waived_amount=Decimal(waived))
    db.add(schedule)
    db.flush()
    return order, schedule


def _sync(db, user):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user
    created, resolved, _ = sync_overdue_installment_notifications_for_user(db, user, as_of=TODAY)
    assert resolved == 0
    return created


def _notifications(db, user=1):
    return db.scalars(select(Notification).where(Notification.recipient_user_id == user,
        Notification.notification_type == "INSTALLMENT_OVERDUE")).all()


def test_overdue_notification_matches_real_unpaid_stock_sale_and_owner_scope(seeded_db):
    order, overdue = _schedule(seeded_db, 1, received="20", waived="10")
    _schedule(seeded_db, 2, owner=2)
    _schedule(seeded_db, 3, due=TODAY)
    _schedule(seeded_db, 4, received="50", waived="50")
    _schedule(seeded_db, 5, kind="PICKUP_SALE")
    _schedule(seeded_db, 6, status="CANCELLED")
    _schedule(seeded_db, 7, status="SETTLED")
    assert _sync(seeded_db, _user()) == 1
    notices = _notifications(seeded_db)
    assert len(notices) == 1
    assert notices[0].entity_type == "installment_schedule"
    assert notices[0].entity_id == str(overdue.id)
    assert order.order_no in notices[0].message
    assert "70.00" in notices[0].message
    assert _sync(seeded_db, _user()) == 0
    assert _sync(seeded_db, _user(2)) == 1
    assert len(_notifications(seeded_db, 2)) == 1


def test_disabled_retains_existing_and_reenable_only_creates_current_overdue(seeded_db):
    _, old = _schedule(seeded_db, 1)
    assert _sync(seeded_db, _user()) == 1
    config = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒设置", options=[
        {"value": "overdue_installments_enabled", "label": "0"}], created_by="pytest", updated_by="pytest")
    seeded_db.add(config)
    _, repaid = _schedule(seeded_db, 2)
    _, current = _schedule(seeded_db, 3)
    assert _sync(seeded_db, _user()) == 0
    repaid.received_amount = repaid.due_amount
    config.options = [{"value": "overdue_installments_enabled", "label": "1"}]
    seeded_db.flush()
    assert _sync(seeded_db, _user()) == 1
    assert {n.entity_id for n in _notifications(seeded_db)} == {str(old.id), str(current.id)}


def test_due_window_is_separate_from_overdue_and_respects_owner(seeded_db):
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    _schedule(seeded_db, 1, due=TODAY)
    _schedule(seeded_db, 2, due=TODAY + timedelta(days=2))
    _schedule(seeded_db, 3, due=TODAY + timedelta(days=3))
    _schedule(seeded_db, 4, owner=2, due=TODAY)
    _schedule(seeded_db, 5, due=TODAY, received="75", waived="25")
    assert _sync(seeded_db, user) == 0
    config = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "installment_owner_only", "label": "1"}, {"value": "installment_due_days", "label": "0"}])
    seeded_db.add(config)
    seeded_db.flush()
    assert _sync(seeded_db, user) == 1
    config.options = [config.options[0], {"value": "installment_due_days", "label": "2"}]
    seeded_db.flush()
    assert _sync(seeded_db, user) == 1
    assert _sync(seeded_db, user) == 0
    assert not _notifications(seeded_db)
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user
    assert sync_overdue_installment_notifications_for_user(seeded_db, user, as_of=TODAY + timedelta(days=1)) == (2, 1, 0)
    assert len(_notifications(seeded_db)) == 1


def test_user_without_installment_read_permission_gets_no_notification(seeded_db):
    _schedule(seeded_db, 1)
    assert _sync(seeded_db, CurrentUser(id=1, username="seeduser1")) == 0
    assert not _notifications(seeded_db)


def test_sync_auto_reads_only_visible_settled_periods_once(seeded_db, seeded_client):
    from app.domain.foundation import AuditLog
    from app.domain.users import User

    user = _user()
    operator = seeded_db.get(User, user.id)
    operator.role = "OPERATOR"
    operator.owner_scope = "SELF"
    seeded_db.flush()
    auth = {"Authorization": f"Bearer {build_access_token(user)}"}
    order, first = _schedule(seeded_db, 1, due=date(2000, 1, 1))
    _, partial = _schedule(seeded_db, 2, due=date(2000, 1, 1))
    assert _sync(seeded_db, user) == 2
    first.received_amount = Decimal("70")
    first.waived_amount = Decimal("30")
    partial.received_amount = Decimal("99")
    seeded_db.flush()

    def sync():
        response = seeded_client.post("/api/notifications/sync-reminders", headers=auth)
        assert response.status_code == 200, response.text
        return response.json().get("resolved", 0)

    assert sync() == 0
    seeded_db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒设置", options=[
        {"value": "auto_read_installment", "label": "1"}]))
    order.owner_id = 2
    seeded_db.flush()
    assert sync() == 0
    order.owner_id = 1
    seeded_db.flush()
    assert sync() == 1
    assert sync() == 0
    notices = {item.entity_id: item for item in _notifications(seeded_db)}
    assert notices[str(first.id)].read_at is not None and notices[str(partial.id)].read_at is None
    audit = seeded_db.scalars(select(AuditLog).where(AuditLog.action == "REMINDER_AUTO_READ")).one()
    assert audit.after_json["notifications"] == {"INSTALLMENT_OVERDUE": [notices[str(first.id)].notification_no]}


def test_each_overdue_period_creates_one_notice(seeded_db, seeded_client):
    _, first = _schedule(seeded_db, 1, due=date(2000, 1, 1))
    second = InstallmentSchedule(installment_id=first.installment_id, period_no=2,
        due_on=date(2000, 1, 1), due_amount=100, received_amount=0, waived_amount=0)
    seeded_db.add(second)
    seeded_db.flush()
    auth = {"Authorization": f"Bearer {build_access_token(_user())}"}
    result = seeded_client.post("/api/notifications/sync-reminders", headers=auth)
    assert result.status_code == 200, result.text
    assert result.json()["created"] == 2
    assert {n.entity_id for n in _notifications(seeded_db)} == {str(first.id), str(second.id)}
    assert seeded_client.post("/api/notifications/sync-reminders", headers=auth).json()["created"] == 0


def test_concurrent_overdue_sync_creates_one_notification(v1_engine):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from uuid import uuid4

    from sqlalchemy import create_engine, event, text
    from sqlalchemy.orm import Session

    from app.domain.base import Base
    from app.domain.users import User
    from app.settings.field_definitions.seeds import seed_foundation

    schema = f"overdue_concurrency_{uuid4().hex[:12]}"
    with v1_engine.begin() as connection:
        connection.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(v1_engine.url, connect_args={"options": f"-c search_path={schema}"})
    try:
        Base.metadata.create_all(engine)
        with Session(engine) as setup:
            seed_foundation(setup, actor="pytest", include_example_data=True)
            setup.add(User(id=1, username="seeduser1", display_name="test", password_hash="test", role="OPERATOR", owner_scope="SELF"))
            setup.flush()
            _, schedule = _schedule(setup, 1)
            schedule_id = schedule.id
            setup.commit()

        first_created, second_lock_attempted, second_finished = Event(), Event(), Event()

        def first_sync():
            with Session(engine) as session:
                created = _sync(session, _user())
                first_created.set()
                assert second_lock_attempted.wait(10)
                assert not second_finished.wait(0.2), "第二个同步在首个事务提交前完成"
                session.commit()
                return created

        def second_sync():
            assert first_created.wait(10)
            try:
                with Session(engine) as session:
                    def before(_conn, _cursor, statement, _params, _context, _many):
                        if "FOR NO KEY UPDATE" in statement.upper():
                            second_lock_attempted.set()
                    event.listen(session.connection(), "before_cursor_execute", before)
                    created = _sync(session, _user())
                    session.commit()
                    return created
            finally:
                second_finished.set()

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(first_sync)
            second = pool.submit(second_sync)
            assert first.result(timeout=20) == 1
            assert second.result(timeout=20) == 0
        with Session(engine) as session:
            messages = _notifications(session)
            assert len(messages) == 1
            assert messages[0].entity_id == str(schedule_id)
    finally:
        engine.dispose()
        with v1_engine.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


def test_unmarked_overdue_matches_dashboard_list_and_reminder(seeded_client, seeded_db, headers):
    past = date.today() - timedelta(days=1)
    order, period = _schedule(seeded_db, 1, due=past)
    due_today, _ = _schedule(seeded_db, 2, due=date.today())
    covered, _ = _schedule(seeded_db, 3, due=past, received="80", waived="20", status="OVERDUE")
    cancelled, _ = _schedule(seeded_db, 4, due=past, status="CANCELLED")
    seeded_db.add(InstallmentSchedule(installment_id=period.installment_id, period_no=2, due_on=past,
                                      due_amount=20, received_amount=5, waived_amount=0))
    seeded_db.flush()
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user
    assert sync_overdue_installment_notifications_for_user(seeded_db, _user()) == (2, 0, 0)
    summary = seeded_client.get("/api/workbench/summary", headers=headers).json()
    assert summary["installments"]["overdue_count"] == 1
    page = seeded_client.get("/api/installments", headers=headers,
                             params={"status": "OVERDUE", "contract_type": "STOCK_SALE"}).json()
    assert [item["order_id"] for item in page["items"]] == [order.id]
    assert page["items"][0]["is_overdue"] and page["items"][0]["status"] == "PENDING"
    item = page["items"][0]
    assert item["display_status"] == "OVERDUE"
    assert [row["display_status"] for row in item["schedules"]] == ["OVERDUE", "OVERDUE"]
    ledger = seeded_client.get("/api/orders", headers=headers)
    assert ledger.status_code == 200, ledger.text
    statuses = {row["id"]: (row["installment_status"], row["installment_display_status"]) for row in ledger.json()["items"]}
    assert statuses[order.id] == ("PENDING", "OVERDUE")
    assert statuses[due_today.id] == ("PENDING", "ACTIVE")
    assert statuses[covered.id] == ("OVERDUE", "ACTIVE")
    assert statuses[cancelled.id] == ("CANCELLED", "CANCELLED")


def test_extension_retires_old_due_and_overdue_then_reminds_once_per_new_date(seeded_db):
    from app.business.installments.repayments.extend import extend_schedule
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync

    db = seeded_db
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                     options=[{"value": "installment_due_days", "label": "0"}]))
    _, period = _schedule(db, 1, due=TODAY)
    user = _user()
    assert sync(db, user, as_of=TODAY) == (1, 0, 0)
    assert sync(db, user, as_of=TODAY + timedelta(days=1)) == (1, 1, 0)
    new_date = TODAY + timedelta(days=3)
    extend_schedule(db, period.installment_id, period_no=1, new_due_on=new_date, actor="pytest", reason="延期")
    assert sync(db, user, as_of=TODAY + timedelta(days=1)) == (0, 1, 0)
    assert sync(db, user, as_of=new_date) == (1, 0, 0)
    assert sync(db, user, as_of=new_date) == (0, 0, 0)
    assert sync(db, user, as_of=new_date + timedelta(days=1)) == (1, 1, 0)
    assert sync(db, user, as_of=new_date + timedelta(days=2)) == (0, 0, 0)
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 4
    for row in rows:
        assert (row.read_at is None) == (str(new_date) in row.message and row.notification_type == "INSTALLMENT_OVERDUE")


def test_cancelled_contract_retires_due_and_overdue_preserving_history(seeded_db):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync
    from app.business.installments.dispositions.cancel import cancel_installment
    from integration.shared.installment_service_data import _account, _buy, _contract, _order

    db = seeded_db
    order = _order(db, order_type="HS", owner_id=1, account_id=_account(db, "cancel-notices").id)
    _buy(db, order.id, "70")
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=TODAY)
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                     options=[{"value": "installment_due_days", "label": "0"}]))
    db.flush()
    user = _user()
    tomorrow = TODAY + timedelta(days=1)
    assert sync(db, user, as_of=TODAY) == (1, 0, 0)
    assert sync(db, user, as_of=tomorrow) == (1, 1, 0)
    cancel_installment(db, item.id, cancelled_on=tomorrow, actor="pytest", reason="取消",
                       refund_amount=Decimal("0"), refund_pool_id=None)
    assert sync(db, user, as_of=tomorrow) == (0, 1, 0)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 2 and all(row.read_at and item.inst_no in row.message for row in rows)


def test_recovered_contract_retires_only_its_own_period_notices(seeded_db):
    from app.business.installments.dispositions.recovery import recover_account
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync
    from integration.shared.installment_service_data import _account, _buy, _contract, _order

    db = seeded_db
    order = _order(db, order_type="HS", owner_id=1, account_id=_account(db, "recover-notices").id)
    _buy(db, order.id, "70")
    day = date.today() - timedelta(days=1)
    item = _contract(db, order.id, contract_type="STOCK_SALE", down_payment="0", periods=1,
                     per_period="100", first_due_on=day)
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒",
                     options=[{"value": "installment_due_days", "label": "0"}]))
    _, other = _schedule(db, 99, due=day)
    user = _user()
    assert sync(db, user, as_of=day) == (2, 0, 0)
    assert sync(db, user, as_of=date.today()) == (2, 2, 0)
    recover_account(db, item.id, occurred_on=date.today(), recovery_cost=Decimal("30"), actor="pytest", note="回收")
    assert sync(db, user, as_of=date.today()) == (0, 1, 0)
    assert sync(db, user, as_of=date.today()) == (0, 0, 0)
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 4
    for row in rows:
        assert (row.read_at is None) == (row.entity_id == str(other.id) and row.notification_type == "INSTALLMENT_OVERDUE")


def test_period_balance_refresh_preserves_read_message_and_number(seeded_db):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync

    db = seeded_db
    _, period = _schedule(db, 1)
    assert _sync(db, _user()) == 1
    notice, = _notifications(db)
    number = notice.notification_no
    period.waived_amount = Decimal("25")
    db.flush()
    assert sync(db, _user(), as_of=TODAY) == (0, 0, 1)
    assert notice.message.endswith("待还 75.00")
    from app.workbench.notifications.service import mark_read_batch
    mark_read_batch(db, [notice.id], recipient_user_id=1, actor="pytest")
    period.received_amount = Decimal("40")
    db.flush()
    assert sync(db, _user(), as_of=TODAY) == (0, 0, 0)
    db.expire_all()
    saved, = _notifications(db)
    assert saved.notification_no == number and saved.read_at and saved.message.endswith("待还 75.00")


def test_reopen_auto_read_period_notice_after_receipt_correction(seeded_db):
    """实收更正后只恢复当期系统自动关闭的提醒，忽略人工已读和被替代的到期提醒。"""
    from app.workbench.notifications.automation import resolve_completed_reminders
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync
    from app.workbench.notifications.service import mark_read_batch

    db, user = seeded_db, _user()
    db.add(OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "installment_due_days", "label": "1"}, {"value": "auto_read_installment", "label": "1"},
    ]))
    _, defaulted = _schedule(db, 1, due=TODAY, status="DEFAULTED")
    _, manual = _schedule(db, 2, due=TODAY)
    tomorrow = TODAY + timedelta(days=1)
    _, due = _schedule(db, 3, due=tomorrow)
    _, overdue = _schedule(db, 4, due=TODAY)
    assert sync(db, user, as_of=TODAY) == (4, 0, 0)
    assert sync(db, user, as_of=tomorrow) == (3, 3, 0)
    rows = {item.entity_id: item for item in _notifications(db)}
    manual_id = rows[str(manual.id)].id
    mark_read_batch(db, [manual_id], recipient_user_id=user.id, actor="pytest")
    for period in (defaulted, manual, due, overdue):
        period.received_amount = Decimal("100")
    db.flush()
    assert sync(db, user, as_of=tomorrow)[1] == 1
    assert resolve_completed_reminders(db, user) == 2
    for period in (defaulted, manual, due, overdue):
        period.received_amount = Decimal("40")
    db.flush()
    assert sync(db, user, as_of=tomorrow) == (0, 0, 3)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    db.expire_all()
    notices = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(notices) == 7
    assert {(row.entity_id, row.notification_type) for row in notices if row.read_at is None} == {
        (str(defaulted.id), "INSTALLMENT_OVERDUE"), (str(overdue.id), "INSTALLMENT_OVERDUE"),
        (str(due.id), "INSTALLMENT_DUE"),
    }
    assert all(row.message.endswith("待还 60.00") for row in notices if row.read_at is None)
    assert db.get(Notification, manual_id).read_at


def test_due_notice_only_retires_when_recipient_gets_overdue_notice(seeded_db):
    from app.workbench.notifications.installments import sync_overdue_installment_notifications_for_user as sync

    db = seeded_db
    config = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="提醒", options=[
        {"value": "installment_due_days", "label": "0"},
        {"value": "overdue_installments_enabled", "label": "0"},
    ])
    db.add(config)
    _schedule(db, 1, due=TODAY)
    user = _user()
    other = CurrentUser.build(id=2, username="second", roles=["ADMIN"], owner_scope="ALL")
    tomorrow = TODAY + timedelta(days=1)
    assert sync(db, user, as_of=TODAY) == (1, 0, 0)
    assert sync(db, other, as_of=TODAY) == (1, 0, 0)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    config.options = [config.options[0], {"value": "overdue_installments_enabled", "label": "1"}]
    db.flush()
    assert sync(db, user, as_of=tomorrow) == (1, 1, 0)
    assert sync(db, user, as_of=tomorrow) == (0, 0, 0)
    db.expire_all()
    rows = db.scalars(select(Notification).where(Notification.entity_type == "installment_schedule")).all()
    assert len(rows) == 3
    assert {(r.recipient_user_id, r.notification_type) for r in rows if not r.read_at} == {
        (user.id, "INSTALLMENT_OVERDUE"), (other.id, "INSTALLMENT_DUE"),
    }
