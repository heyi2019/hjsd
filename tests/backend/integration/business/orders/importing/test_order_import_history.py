"""ORDERIMPORT-03 订单导入历史及撤回。"""
from __future__ import annotations

from io import BytesIO
import pytest
from openpyxl import Workbook
from app.business.orders.importing.parsing.parser import parse_order_import
from app.core.errors import Validation

pytestmark = pytest.mark.db


def test_reverted_import_event_number_is_not_reused(seeded_client, seeded_db, headers):
    from datetime import date
    from io import BytesIO
    from openpyxl import Workbook
    from app.business.orders.creation.create import create_order
    from app.business.orders.event_processing.events import post_event

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 17), actor="pytest")
    seeded_db.commit()
    book = Workbook()
    book.active.title = "主订单信息"
    book.active.append(["订单号", "业务类型"])
    book.active.append([order.order_no, "代挂"])
    sheet = book.create_sheet("操作明细")
    sheet.append(["订单号", "事件号", "动作", "运营动作", "动作时间", "运营详情(JSON)"])
    sheet.append([order.order_no, f"{order.order_no}-EV-OPERATE-01", "运营", "寄售", "2026-10-17",
                  '{"consignment_platforms":["千寻"]}'])
    output = BytesIO()
    book.save(output)
    imported = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "update", "sections": "events"},
        files={"file": ("事件.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert imported.status_code == 200, imported.text
    reverted = seeded_client.post(f"/api/order-imports/history/{imported.json()['batch_id']}/revert", headers=headers)
    assert reverted.status_code == 200, reverted.text
    repeated = seeded_client.post("/api/order-imports/execute", headers=headers,
        data={"existing": "update", "sections": "events"},
        files={"file": ("事件.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert repeated.status_code == 422
    assert "事件号与当前订单编号顺序不一致" in repeated.text
    event, _ = post_event(seeded_db, order.id, event_type="OPERATE", operation_type="CONSIGNMENT",
                          occurred_on=date(2026, 10, 18), actor="pytest",
                          form_extra={"consignment_platforms": ["千寻"]})
    assert event.event_no == f"{order.order_no}-EV-OPERATE-02"


def test_import_history_without_paging_returns_all_visible_batches(seeded_client, seeded_db, headers):
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    from app.shared.audit import record_audit

    batches = [
        AuditLog(entity_type="order_import_batch", action=AuditAction.ORDER_IMPORT.value, actor="operator",
                 after_json={"file_name": f"{index}.csv", "created": 1, "reversible": True})
        for index in range(501)
    ]
    seeded_db.add_all(batches)
    seeded_db.flush()
    ids = [batch.id for batch in reversed(batches)]
    record_audit(seeded_db, entity_type="order_import_batch", action=AuditAction.ORDER_IMPORT_REVERT,
                 entity_id=ids[-1], actor="admin")
    other = record_audit(seeded_db, entity_type="order_import_batch", action=AuditAction.ORDER_IMPORT,
                         after={"file_name": "管理员.csv"}, actor="admin")
    seeded_db.commit()
    url = "/api/order-imports/history"
    operator = {"X-Dev-User": "operator"}
    response = seeded_client.get(url, headers=operator)
    assert response.status_code == 200, response.text
    history = response.json()
    assert isinstance(history, list)
    assert [item["id"] for item in history] == ids
    assert history[-1]["status"] == "reverted" and not history[-1]["reversible"]
    assert [item["id"] for item in seeded_client.get(url, headers=headers).json()] == [other.id, *ids]
    day = history[0]["imported_at"][:10]
    params = {"limit": 1, "file_name": "500.CSV", "actor": "operator", "from_date": day, "to_date": day}
    filtered = seeded_client.get(url, headers=operator, params=params).json()
    assert filtered["total"] == 1 and filtered["items"] == history[:1]
    assert seeded_client.get(url, headers=operator, params={"actor": "admin"}).json() == []
    assert seeded_client.get(url, headers=headers, params={"file_name": "%"}).json() == []
    assert seeded_client.get(url, headers=headers, params={"to_date": "2000-01-01"}).json() == []
    assert seeded_client.get(url, headers=headers, params={"from_date": day, "to_date": "2000-01-01"}).status_code == 422
    first = seeded_client.get(url, headers=operator, params={"limit": 2}).json()
    assert first == {"items": history[:2], "total": 501, "limit": 2, "offset": 0}
    last = seeded_client.get(url, headers=operator, params={"offset": 500}).json()
    assert last == {"items": history[-1:], "total": 501, "limit": 10, "offset": 500}


def test_import_history_is_paged_after_user_filtering(seeded_client, seeded_db, headers):
    """批次按本人身份分页，改名后仍能查审计和撤回本人批次，不能操作他人批次。"""
    from sqlalchemy import select
    from app.business.orders.importing.history.batches import list_imports
    from app.business.orders.importing.history.revert import revert_import
    from app.core.errors import PermissionDenied
    from app.core.security import CurrentUser
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    from app.domain.users import User
    from app.settings.audit.visibility import visible_audit
    from app.shared.audit import record_audit

    def upload(number, actor):
        content = f"订单号,业务类型,入库操作人,入库时间\nDG{number},代挂,{'seeduser2' if actor.get('X-Dev-User') == 'operator' else 'admin'},2026-07-30\n".encode()
        result = seeded_client.post("/api/order-imports/execute", headers=actor, data={"existing": "skip"},
                                    files={"file": (f"{number}.csv", content, "text/csv")})
        assert result.status_code == 200, result.text
        return result.json()["batch_id"]

    operator = {"X-Dev-User": "operator"}
    hidden = upload(9510, headers)
    url = "/api/order-imports/history"
    assert seeded_client.get(url, headers=operator).json() == []
    assert seeded_client.post(f"{url}/{hidden}/revert", headers=operator).status_code == 403
    first = upload(9511, operator)
    second = upload(9512, operator)
    third = upload(9513, headers)
    assert seeded_client.post(f"{url}/{first}/revert", headers=headers).status_code == 200
    for actor, offset, expected_id, total, status in (
        (headers, 0, third, 4, "imported"), (operator, 0, second, 2, "imported"),
        (operator, 1, first, 2, "reverted"),
    ):
        page = seeded_client.get(url, headers=actor, params={"limit": 1, "offset": offset}).json()
        assert (page["total"], page["limit"], page["offset"]) == (total, 1, offset)
        assert [(item["id"], item["status"]) for item in page["items"]] == [(expected_id, status)]
        assert page["items"][0]["reversible"] == (status == "imported")
    assert seeded_client.get(url, headers=operator, params={"offset": 2}).json() == {
        "items": [], "limit": 10, "offset": 2, "total": 2,
    }
    for params in ({"offset": -1}, {"limit": 0}, {"limit": 501}):
        assert seeded_client.get(url, headers=headers, params=params).status_code == 422

    account = seeded_db.get(User, 2)
    account.username = "renamed-operator"
    record_audit(seeded_db, actor="operator", entity_type="user", entity_id=account.id,
                 action=AuditAction.USER_UPDATE, before={"username": "operator"}, after={"username": account.username})
    seeded_db.flush()
    renamed = CurrentUser.build(id=account.id, username=account.username, roles=["OPERATOR"])
    page, total = list_imports(seeded_db, renamed, limit=1, offset=0)
    assert total == 2 and page[0]["id"] == second and page[0]["actor"] == "operator"
    stmt = select(AuditLog.id).where(AuditLog.id.in_([hidden, first, second, third]))
    assert set(seeded_db.scalars(visible_audit(seeded_db, stmt, renamed))) == {first, second}
    with pytest.raises(PermissionDenied):
        revert_import(seeded_db, hidden, renamed)
    assert revert_import(seeded_db, second, renamed)["status"] == "reverted"
    assert seeded_db.get(AuditLog, second).actor == "operator"

    # 历史数据若出现同一旧登录名关联多个账号，不据此放开批次权限。
    record_audit(seeded_db, actor="operator", entity_type="user", entity_id=1,
                 action=AuditAction.USER_UPDATE, before={"username": "operator"}, after={"username": "admin"})
    seeded_db.flush()
    assert list_imports(seeded_db, renamed, limit=None, offset=0) == ([], 0)
    assert not seeded_db.scalars(visible_audit(seeded_db, stmt, renamed)).all()
    with pytest.raises(PermissionDenied):
        revert_import(seeded_db, first, renamed)


def test_sale_import_rechecks_access_before_reverting_stock_and_cashflows(seeded_client, seeded_db, headers):
    from sqlalchemy import func, select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order, OrderEvent
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    content = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,提号价,售卖时间,售出金额\n"
               "KU_00956,HS0956,回收,admin,2026-07-30,100,,2026-08-03,150\n").encode()
    request = {"data": {"pool_id": 1, "existing": "skip"}, "files": {"file": ("历史订单.csv", content, "text/csv")}}
    limited = CurrentUser(id=1, username="admin", roles=(), owner_scope="ALL", pool_ids=frozenset({1}),
                          permissions=frozenset({"order.create", "order.event.post", "order.update",
                                                 "order.import", "order.import.revert"}))
    overrides = seeded_client.app.dependency_overrides
    overrides[get_current_user] = lambda: limited
    try:
        preview = seeded_client.post("/api/order-imports/preview", **request)
        assert preview.status_code == 200 and "无权登记售出" in preview.text
    finally:
        overrides.pop(get_current_user)
    response = seeded_client.post("/api/order-imports/execute", headers=headers, **request)
    assert response.status_code == 200, response.text
    batch_id = response.json()["batch_id"]
    history = seeded_client.get("/api/order-imports/history", headers=headers)
    assert history.status_code == 200, history.text
    batch = next(item for item in history.json() if item["id"] == batch_id)
    from app.domain.users import User
    assert batch["actor_display_name"] == seeded_db.scalar(select(User.display_name).where(User.username == batch["actor"]))
    assert (batch["file_name"], batch["created"], batch["status"]) == ("历史订单.csv", 1, "imported")
    audit_actions = seeded_client.get("/api/audit-logs/actions", headers=headers)
    assert audit_actions.status_code == 200
    assert {"ORDER_IMPORT", "ORDER_IMPORT_REVERT"} <= set(audit_actions.json()["items"])
    path = f"/api/order-imports/history/{batch_id}/revert"
    overrides[get_current_user] = lambda: limited
    try:
        assert seeded_client.post(path).status_code == 403
    finally:
        overrides.pop(get_current_user)
    assert sorted(seeded_db.execute(select(Cashflow.direction, Cashflow.amount)).all()) == [
        ("IN", 150), ("OUT", 100),
    ]
    reverted = seeded_client.post(path, headers=headers)
    assert reverted.status_code == 200, reverted.text
    assert reverted.json()["status"] == "reverted"
    assert reverted.json()["actor_display_name"] == batch["actor_display_name"]
    for model in (Order, Account, OrderEvent, Cashflow):
        assert seeded_db.scalar(select(func.count()).select_from(model)) == 0
    assert seeded_client.post(f"/api/order-imports/history/{batch_id}/revert", headers=headers).status_code == 422


@pytest.mark.parametrize("change", ["note", "deposit", "notification"])
def test_import_revert_rejects_later_business_changes_without_partial_deletion(seeded_client, seeded_db, headers, change):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order

    content = ("订单号,业务类型,入库操作人,入库时间,订单备注\n"
               "DG0957,代挂,admin,2026-07-30,导入备注\nDG0958,代挂,admin,2026-07-30,导入备注\n").encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                   files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    batch_id = response.json()["batch_id"]
    order = seeded_db.scalar(select(Order).where(Order.order_no == "DG0957"))
    if change == "note":
        order.note = "后续人工修改"
    elif change == "deposit":
        from datetime import date
        from app.domain.foundation import Pool
        from app.domain.trade_models.deposit_rebate import Deposit

        pool_id = seeded_db.scalar(select(Pool.id).where(Pool.is_default.is_(True)))
        linked = Deposit(pool_id=pool_id, source_order_id=order.id, paid_amount=100, paid_on=date(2026, 8, 1))
        seeded_db.add(linked)
    else:
        from app.domain.notifications import Notification

        linked = Notification(
            notification_no="NTF9000", recipient_user_id=1, notification_type="PROFIT_PENDING",
            title="订单跟进", message="请核对", entity_type="order", entity_id=order.order_no,
        )
        seeded_db.add(linked)
    seeded_db.commit()
    reverted = seeded_client.post(f"/api/order-imports/history/{batch_id}/revert", headers=headers)
    assert reverted.status_code == 422
    assert set(seeded_db.scalars(select(Order.order_no).where(Order.order_no.in_(["DG0957", "DG0958"])))) == {"DG0957", "DG0958"}
    seeded_db.refresh(order)
    if change == "note":
        assert order.note == "后续人工修改"
    else:
        seeded_db.refresh(linked)
        if change == "deposit":
            assert linked.source_order_id == order.id
        else:
            assert linked.entity_id == order.order_no
            assert "订单通知" in reverted.text


def test_import_revert_resolves_team_scope_once_for_batch(seeded_client, seeded_db, headers):
    from sqlalchemy import event, select
    from app.business.orders.importing.history.revert import revert_import
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import Order

    content = ("订单号,业务类型,入库操作人,入库时间,订单备注\n"
               "DG0957,代挂,admin,2026-07-30,甲\nDG0958,代挂,admin,2026-07-30,乙\n").encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    owner_id = seeded_db.scalar(select(Order).where(Order.order_no == "DG0957")).business_operator_ids[0]
    from app.settings.users.teams.writes import create_team
    team = create_team(seeded_db, name="导入组", description=None, actor="admin")
    user = CurrentUser.build(id=owner_id, username="admin", roles=["OPERATOR"], owner_scope="TEAM", team_ids=[team.id])
    reads = []

    def count_team_reads(conn, cursor, statement, parameters, context, executemany):
        if "FROM users" in statement and "team_ids" in statement:
            reads.append(statement)

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", count_team_reads)
    try:
        result = revert_import(seeded_db, response.json()["batch_id"], user)
    finally:
        event.remove(connection, "before_cursor_execute", count_team_reads)
    assert result["status"] == "reverted"
    assert not seeded_db.scalars(select(Order.id).where(Order.order_no.in_(["DG0957", "DG0958"]))).all()
    assert len(reads) == 1


def test_import_revert_rejects_batch_with_invisible_order(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.business.orders.importing.history.revert import revert_import
    from app.core.errors import NotFound
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import Order
    from app.domain.users import User

    content = ("订单号,业务类型,入库操作人,入库时间,订单备注\n"
               "DG0957,代挂,admin,2026-07-30,甲\nDG0958,代挂,admin,2026-07-30,乙\n").encode()
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert response.status_code == 200, response.text
    orders = list(seeded_db.scalars(select(Order).where(Order.order_no.in_(["DG0957", "DG0958"])).order_by(Order.id)))
    owner_id = orders[0].business_operator_ids[0]
    other = seeded_db.scalar(select(User).where(User.id != owner_id))
    orders[1].form_extra = {**(orders[1].form_extra or {}), "business_responsible_ids": [other.id]}
    seeded_db.flush()
    user = CurrentUser.build(id=owner_id, username="admin", roles=["OPERATOR"], owner_scope="SELF")
    with pytest.raises(NotFound, match=f"订单 {orders[1].id} 不存在"):
        revert_import(seeded_db, response.json()["batch_id"], user)
    assert len(seeded_db.scalars(select(Order.id).where(Order.order_no.in_(["DG0957", "DG0958"]))).all()) == 2


@pytest.mark.parametrize("reconciled_on, can_revert", [
    ("2026-07-29", True), ("2026-07-30", False), ("2026-08-04", False),
])
def test_import_revert_checks_reconciliation_date_boundary(seeded_client, seeded_db, headers, reconciled_on, can_revert):
    from datetime import date
    from sqlalchemy import select
    from app.domain.trade_models.order import Order
    from app.finance.reconciliation.create import create_reconciliation
    from app.settings.field_definitions.pools import create_pool

    pool = create_pool(seeded_db, name="撤回对账日期账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,售卖时间,售出金额\n"
               "KU_00960,HS0960,回收,admin,2026-07-30,100,2026-08-03,150\n").encode()
    imported = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": pool.id, "existing": "skip"},
                                  files={"file": ("订单.csv", content, "text/csv")})
    assert imported.status_code == 200, imported.text
    create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=date.fromisoformat(reconciled_on),
                          statement_balance="0", reason="核对", actor="admin")
    seeded_db.commit()

    result = seeded_client.post(f"/api/order-imports/history/{imported.json()['batch_id']}/revert", headers=headers)
    assert result.status_code == (200 if can_revert else 422), result.text
    assert (seeded_db.scalar(select(Order.id).where(Order.order_no == "HS0960")) is None) == can_revert


def test_import_revert_waits_for_concurrent_reconciliation(v1_engine):
    from concurrent.futures import ThreadPoolExecutor, TimeoutError as FutureTimeout
    from datetime import date
    from threading import Event
    from uuid import uuid4
    from sqlalchemy import create_engine, event, select
    from sqlalchemy.orm import sessionmaker
    from app.business.orders.importing.execute import execute_order_import
    from app.business.orders.importing.history.revert import revert_import
    from app.core.security import CurrentUser
    from app.domain.base import Base
    from app.domain.trade_models.cashflow import BalanceSnapshot
    from app.domain.trade_models.order import Order
    from app.domain.users import User
    from app.finance.reconciliation.create import create_reconciliation
    from app.settings.field_definitions.catalog_seed import seed_catalog
    from app.settings.field_definitions.pools import create_pool
    from app.settings.field_definitions.seeds import seed_foundation

    database = f"heijin_import_revert_test_{uuid4().hex}"
    admin_engine = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin_engine.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    factory = sessionmaker(bind=engine, autoflush=False)
    content = ("库存编号,订单号,业务类型,入库操作人,入库时间,回收价,售卖时间,售出金额\n"
               "KU_00960,HS0960,回收,admin,2026-07-30,100,2026-08-03,150\n").encode()
    reached = Event()

    def revert(batch_id, user):
        with factory() as session:
            def capture(_conn, _cursor, statement, _params, _context, _many):
                sql = statement.lower()
                if "from balance_snapshots" in sql or ("from pools" in sql and "for no key update" in sql):
                    reached.set()
            event.listen(session.connection(), "before_cursor_execute", capture)
            try:
                revert_import(session, batch_id, user)
                session.commit()
                return "reverted"
            except Validation as exc:
                session.rollback()
                return exc.message

    try:
        Base.metadata.create_all(engine)
        with factory() as session:
            seed_foundation(session, actor="pytest")
            seed_catalog(session, actor="pytest")
            employee = User(username="admin", display_name="admin", password_hash="unused", role="ADMIN", owner_scope="ALL")
            session.add(employee)
            session.flush()
            user = CurrentUser.build(id=employee.id, username="admin", roles=["ADMIN"], owner_scope="ALL")
            pool_id = create_pool(session, name="撤回并发对账账户", actor="pytest", is_default=True).id
            session.commit()
            result = execute_order_import(session, parse_order_import("订单.csv", content), existing="skip", sections=set(), user=user, pool_id=pool_id)
            batch_id = result["batch_id"]
            session.commit()
        with factory() as reconciliation, ThreadPoolExecutor(max_workers=1) as executor:
            create_reconciliation(reconciliation, pool_id=pool_id, reconciled_on=date(2026, 8, 3),
                                  statement_balance="50", actor="admin")
            future = executor.submit(revert, batch_id, user)
            try:
                assert reached.wait(10), "撤回未到达账户锁或对账检查"
                try:
                    early = future.result(timeout=0.3)
                except FutureTimeout:
                    early = None
            finally:
                reconciliation.commit()
            assert early is None, f"对账尚未提交，撤回已提前结束：{early}"
            assert "对账" in future.result(timeout=10)
        with factory() as session:
            assert session.scalar(select(Order.id).where(Order.order_no == "HS0960")) is not None
            assert session.scalar(select(BalanceSnapshot.id).where(BalanceSnapshot.pool_id == pool_id)) is not None
    finally:
        engine.dispose()
        with admin_engine.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}"')
        admin_engine.dispose()


def test_import_revert_restores_updated_order_without_changing_prior_cashflows(seeded_client, seeded_db, headers):
    from datetime import date
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="撤回更新账户", actor="pytest", is_default=True)
    seeded_db.commit()
    initial = ("订单号,业务类型,入库操作人,入库时间,回收价,订单备注\n"
               "HS0959,回收,admin,2026-07-30,100,原备注\n").encode()
    created = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                                  files={"file": ("原订单.csv", initial, "text/csv")})
    assert created.status_code == 200, created.text
    update = "订单号,业务类型,订单备注\nHS0959,回收,新备注\n".encode()
    changed = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "update"},
                                  files={"file": ("更新.csv", update, "text/csv")})
    assert changed.status_code == 200, changed.text
    revert = seeded_client.post(f"/api/order-imports/history/{changed.json()['batch_id']}/revert", headers=headers)
    assert revert.status_code == 200, revert.text
    seeded_db.expire_all()
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0959"))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    assert (order.note, order.trade_date, flow.amount, flow.occurred_on) == ("原备注", date(2026, 7, 30), 100, date(2026, 7, 30))


def test_import_history_never_deletes_recorded_rebates(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.deposit_rebate import RebateRecord

    pool = seeded_db.scalar(select(Pool).where(Pool.is_default.is_(True)))
    workbook = Workbook()
    main = workbook.active
    main.title = "主订单信息"
    main.append(["订单号", "业务类型", "入库时间", "入库操作人"])
    main.append(["DG0957", "代挂", "2026-07-30", "admin"])
    rebates = workbook.create_sheet("返点明细")
    rebates.append(["订单号", "返点单号", "返点类型", "返点金额", "收到日期", "资金账户编码"])
    rebates.append(["DG0957", "DG0957-RB01", "卖号返点", "10", "2026-08-03", pool.code])
    output = BytesIO()
    workbook.save(output)
    response = seeded_client.post("/api/order-imports/execute", headers=headers, data={"existing": "skip", "sections": "rebates"},
                                   files={"file": ("返点.xlsx", output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})
    assert response.status_code == 200, response.text
    batch_id = response.json()["batch_id"]
    history = seeded_client.get("/api/order-imports/history", headers=headers).json()
    batch = next(item for item in history if item["id"] == batch_id)
    assert not batch["reversible"] and "返点" in batch["reason"]
    assert seeded_client.post(f"/api/order-imports/history/{batch_id}/revert", headers=headers).status_code == 422
    assert seeded_db.scalar(select(RebateRecord.id).where(RebateRecord.rebate_no == "DG0957-RB01")) is not None


def test_reverting_inventory_addition_allows_prior_import_to_be_reverted(seeded_client, seeded_db, headers, monkeypatch):
    from datetime import datetime, timedelta
    from sqlalchemy import func, select
    from app.core import time as app_time
    from app.domain.enums import AuditAction
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    clock = [datetime.now().replace(microsecond=0)]

    class ControlledDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return clock[0] if tz is None else clock[0].astimezone(tz)

    monkeypatch.setattr(app_time, "datetime", ControlledDateTime)
    create_pool(seeded_db, name="补库存撤回账户", actor="pytest", is_default=True)
    seeded_db.commit()
    initial = ("订单号,业务类型,入库操作人,入库时间,回收价,提号价\n"
               "TH0958,提号,admin,2026-07-30,,100\n").encode()
    first = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "skip"},
                               files={"file": ("订单.csv", initial, "text/csv")})
    assert first.status_code == 200, first.text
    enriched = initial.replace("订单号,".encode(), "库存编号,订单号,".encode(), 1).replace(b"TH0958,", b"KU_00958,TH0958,", 1)
    second = seeded_client.post("/api/order-imports/execute", headers=headers, data={"pool_id": 1, "existing": "inventory"},
                                files={"file": ("库存.csv", enriched, "text/csv")})
    assert second.status_code == 200, second.text
    imported_at = clock[0]
    clock[0] += timedelta(seconds=2)  # 明确跨过秒级审计时间边界，无需等待真实时间。
    reverted = seeded_client.post(f"/api/order-imports/history/{second.json()['batch_id']}/revert", headers=headers)
    assert reverted.status_code == 200, reverted.text
    seeded_db.expire_all()
    audit = seeded_db.scalar(select(AuditLog).where(
        AuditLog.entity_type == "order_import_batch",
        AuditLog.entity_id == str(second.json()["batch_id"]),
        AuditLog.action == AuditAction.ORDER_IMPORT_REVERT.value,
    ))
    assert audit is not None and audit.occurred_at == imported_at + timedelta(seconds=2)
    order = seeded_db.scalar(select(Order).where(Order.order_no == "TH0958"))
    assert order.account_id is None
    assert seeded_db.scalar(select(func.count()).select_from(Account)) == 0
    assert seeded_db.scalar(select(func.count()).select_from(Cashflow)) == 1
    reverted_first = seeded_client.post(f"/api/order-imports/history/{first.json()['batch_id']}/revert", headers=headers)
    assert reverted_first.status_code == 200, reverted_first.text


def test_sold_order_reimport_after_revert_assigns_fresh_numbers_and_posts_once(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.account import Account
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.trade_models.order import Order
    from app.settings.field_definitions.pools import create_pool

    create_pool(seeded_db, name="售出导入结算账户", actor="pytest", is_default=True)
    seeded_db.commit()
    content = ("业务类型,入库操作人,入库时间,回收价,售卖时间,售卖操作人,售出金额\n"
               "回收,admin,2026-10-01,100,2026-10-03,admin,180\n").encode()

    def upload(action, token=None):
        data = {"pool_id": 1, "existing": "skip"}
        if token:
            data["numbering_token"] = token
        return seeded_client.post(f"/api/order-imports/{action}", headers=headers, data=data,
                                  files={"file": ("已售订单.csv", content, "text/csv")})

    def check_and_import():
        preview = upload("preview")
        assert preview.status_code == 200, preview.text
        plan = preview.json()
        row = plan["rows"][0]
        assert row["action"] == "create", row
        response = upload("execute", plan["numbering_token"])
        assert response.status_code == 200, response.text
        assert seeded_db.scalars(select(Order.order_no)).all() == [row["order_no"]]
        assert seeded_db.scalars(select(Account.stock_no)).all() == [row["stock_no"]]
        assert sorted(seeded_db.execute(select(Cashflow.direction, Cashflow.amount)).all()) == [
            ("IN", 180), ("OUT", 100),
        ]
        return response.json()["batch_id"], plan

    first, original = check_and_import()
    reverted = seeded_client.post(f"/api/order-imports/history/{first}/revert", headers=headers)
    assert reverted.status_code == 200, reverted.text
    for model in (Order, Account, Cashflow):
        assert seeded_db.scalar(select(model.id)) is None
    assert upload("execute", original["numbering_token"]).status_code == 422
    second, current = check_and_import()
    for key in ("order_no", "stock_no"):
        assert original["rows"][0][key] != current["rows"][0][key]
    history = seeded_client.get("/api/order-imports/history", headers=headers)
    assert history.status_code == 200
    batches = {batch["id"]: batch for batch in history.json()}
    assert batches[first]["status"] == "reverted" and not batches[first]["reversible"]
    assert batches[second]["status"] == "imported" and batches[second]["reversible"]


def test_import_preview_stale_note_and_batch_receipt(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.order import Order

    base = "/api/order-imports"
    initial = "订单号,业务类型,入库操作人,入库时间,回收价,订单备注\nHS0981,回收,admin,2026-07-30,100,原备注\n".encode()
    request = {"data": {"pool_id": 1, "existing": "skip"}, "files": {"file": ("订单.csv", initial, "text/csv")}}
    preview = seeded_client.post(base + "/preview", headers=headers, **request).json()
    request["data"]["expected_revision"] = preview["revision"]
    key = {**headers, "Idempotency-Key": "import-new"}
    result = seeded_client.post(base + "/execute", headers=key, **request)
    assert result.status_code == 200, result.text
    seeded_db.commit()
    assert seeded_client.post(base + "/execute", headers=key, **request).json() == result.json()
    assert seeded_client.post(base + "/execute/confirmation", headers=key, **request).json() == result.json()
    update = "订单号,业务类型,订单备注\nHS0981,回收,导入备注\n".encode()
    request = {"data": {"pool_id": 1, "existing": "update"}, "files": {"file": ("修改.csv", update, "text/csv")}}
    preview = seeded_client.post(base + "/preview", headers=headers, **request).json()
    request["data"]["expected_revision"] = preview["revision"]
    order = seeded_db.scalar(select(Order).where(Order.order_no == "HS0981"))
    order.note = "预检后人工修正"
    seeded_db.commit()
    assert seeded_client.post(base + "/execute", headers=key, **request).status_code == 409
    stale = seeded_client.post(base + "/execute", headers={**headers, "Idempotency-Key": "import-edit"}, **request)
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    seeded_db.refresh(order)
    assert order.note == "预检后人工修正"


def test_import_rejects_number_taken_after_snapshot(seeded_client, headers, monkeypatch):
    """抢占编号发生在锁定已有行之后时，不得把新增变成覆盖或跳过。"""
    from datetime import date
    from app.business.orders.importing import execute
    from app.business.orders.creation.create import create_order

    initial = "订单号,业务类型,入库操作人,入库时间,回收价,订单备注\nHS0982,回收,admin,2026-07-30,100,文件备注\n".encode()
    request = {"data": {"pool_id": 1, "existing": "skip"}, "files": {"file": ("订单.csv", initial, "text/csv")}}
    preview = seeded_client.post("/api/order-imports/preview", headers=headers, **request).json()
    request["data"]["expected_revision"] = preview["revision"]
    reserve = execute.reserve_order_numbers

    def occupy_number(session, numbers):
        create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", imported_order_no="HS0982", bind_inventory=False,
                     trade_date=date(2026, 7, 30), actor="pytest", note="并发录入")
        reserve(session, numbers)

    monkeypatch.setattr(execute, "reserve_order_numbers", occupy_number)
    result = seeded_client.post("/api/order-imports/execute", headers={**headers, "Idempotency-Key": "race-create"}, **request)
    assert result.status_code == 409, result.text
    assert result.json()["code"] == "VERSION_CONFLICT"
