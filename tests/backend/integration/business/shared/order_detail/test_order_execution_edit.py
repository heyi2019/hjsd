"""API-01 订单详情编辑接口的账号、事件与资金契约。"""

from _deposit_test_data import deposit_counterparty

from datetime import date, datetime
from decimal import Decimal
import pytest
from _execution_snapshot import event_original

from sqlalchemy import event as sqlalchemy_event, select
from sqlalchemy.orm import Session

from app.business.inventory.account_create import create_account
from app.domain.foundation import AuditLog
from app.domain.foundation import Pool
from app.domain.trade_models.account import Account
from app.domain.trade_models.cashflow import BalanceSnapshot, Cashflow, Reconciliation
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
from app.core.database import get_db
from app.customers.profiles.customer_ops.writes import create_customer
from app.domain.parties import OrderCustomerRole

pytestmark = pytest.mark.db


def _cashflow_original(flow, *fields):
    from datetime import datetime
    values = {
        "amount": str(flow.amount),
        "pool_id": flow.pool_id,
        "note": flow.note or "",
        "operator_user_ids": flow.operator_user_ids or [],
        "occurred_at": datetime.combine(flow.occurred_on, flow.created_at.time()).isoformat(),
    }
    return {field: values[field] for field in fields}


def test_event_edit_resolves_team_scope_once_for_same_order(seeded_db):
    from app.business.shared.order_detail.editing.events import validate_event_edits
    from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser
    from app.domain.users import User

    owner = seeded_db.scalar(select(User).order_by(User.id))
    account = create_account(seeded_db, game_account="event-batch-scope", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, owner_id=owner.id)
    events = [OrderEvent(event_no=f"batch-event-{index}", order_id=order.id, event_type="OPERATE", amount=0,
                         occurred_on=date(2026, 10, 1), is_posted=True, created_by="pytest", updated_by="pytest") for index in (1, 2)]
    seeded_db.add_all(events)
    seeded_db.flush()
    payload = ExecutionEditRequest(events=[{"id": item.id, "amount": "0", "expected_amount": "0"} for item in events])
    user = CurrentUser.build(id=owner.id, username=owner.username, roles=["OPERATOR"], owner_scope="TEAM", team_ids=[42])
    reads = []

    def count_team_reads(conn, cursor, statement, parameters, context, executemany):
        if "FROM users" in statement and "team_ids" in statement:
            reads.append(statement)

    connection = seeded_db.connection()
    sqlalchemy_event.listen(connection, "before_cursor_execute", count_team_reads)
    try:
        changes, delta = validate_event_edits(seeded_db, account, order.id, payload, user)
    finally:
        sqlalchemy_event.remove(connection, "before_cursor_execute", count_team_reads)
    assert len(changes) == 2
    assert delta == 0
    assert len(reads) == 1


def test_event_edit_rejects_event_from_another_order(seeded_db):
    from app.business.shared.order_detail.editing.events import validate_event_edits
    from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
    from app.core.errors import NotFound
    from app.core.security import CurrentUser

    account = create_account(seeded_db, game_account="event-other-order", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    other = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest")
    event = OrderEvent(event_no="other-order-event", order_id=other.id, event_type="OPERATE", amount=0,
                       occurred_on=date(2026, 10, 1), is_posted=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(event)
    seeded_db.flush()
    payload = ExecutionEditRequest(events=[{"id": event.id, "amount": "0", "expected_amount": "0"}])
    admin = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    with pytest.raises(NotFound, match="执行记录不存在"):
        validate_event_edits(seeded_db, account, order.id, payload, admin)


def test_profile_edit_requires_original_values(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="profile-requires-original", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "profile": {"account_description": "新描述"},
    })
    assert response.status_code == 422, response.text
    assert "并发检查" in response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).account_description is None


def test_order_edit_requires_original_values(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="order-requires-original", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.note = "原备注"
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "orders": [{"order_id": order.id, "note": "新备注"}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Order, order.id).note == "原备注"


@pytest.mark.parametrize("change", [{"note": "新备注"}, {"operator_user_ids": [1]}, {"occurred_at": "2026-10-02T12:00:00"}, {"form_extra": {"receipt": "新凭据"}}])
def test_event_edit_requires_original_non_amount_fields(seeded_client, seeded_db, headers, change):
    account = create_account(seeded_db, game_account="event-requires-original", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _flow = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest", note="原备注")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [{"id": event.id, "expected_amount": "100", "amount": "100", **change}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).note == "原备注"
    assert not seeded_db.get(OrderEvent, event.id).operator_user_ids


@pytest.mark.parametrize("kind", ["event", "cashflow"])
def test_execution_edit_rejects_incomplete_expected_fields(seeded_client, seeded_db, headers, kind):
    account = create_account(seeded_db, game_account=f"partial-snapshot-{kind}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, flow = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest", note="原备注")
    seeded_db.commit()
    item = {"note": "新备注", "operator_user_ids": [1], "expected": {"note": "原备注"}}
    payload = {"events": [], "cashflows": []}
    if kind == "event":
        payload["events"] = [{**item, "id": event.id, "expected_amount": "100", "amount": "100"}]
    else:
        payload["cashflows"] = [{**item, "flow_no": flow.flow_no}]
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    target = seeded_db.get(OrderEvent if kind == "event" else Cashflow, event.id if kind == "event" else flow.id)
    assert target.note == "原备注"
    assert not target.operator_user_ids


def test_stale_quick_profile_does_not_create_operation(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="stale-quick-profile", business_mode="SELF", inventory_type="RECOVERY", account_description="其他人修改", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "profile": {"account_description": "本次修改"},
        "expected_profile": {"account_description": "打开时描述"},
        "new_events": [{"operation_type": "DESCRIPTION", "occurred_at": "2026-10-02T11:00:00", "operator_user_ids": [1]}],
    })
    assert response.status_code == 409, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).account_description == "其他人修改"
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE")) is None


def test_batch_party_edits_reuse_locked_order(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="party-batch-lock", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    customers = [create_customer(seeded_db, display_name=f"参与方{index}", actor="pytest") for index in range(2)]
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id,
                         customer_roles=[(customer.id, "SELLER") for customer in customers])
    seeded_db.commit()
    locks = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and "from orders" in sql and "for update" in sql:
            locks.append(sql)

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "parties": [
            {"order_id": order.id, "entity_type": "customer", "entity_id": customer.id, "role": "SELLER", "operation": "remove"}
            for customer in customers
        ]})
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    assert len(locks) == 1
    assert seeded_db.scalars(select(OrderCustomerRole.id).where(OrderCustomerRole.order_id == order.id)).all() == []
    audits = seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == order.order_no)).all()
    assert {entry.before_json["entity_id"] for entry in audits} == {customer.id for customer in customers}
    assert all(entry.actor == "admin" and entry.after_json is None for entry in audits)
    repeated = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "parties": [
        {"order_id": order.id, "entity_type": "customer", "entity_id": customers[0].id, "role": "SELLER", "operation": "remove"}
    ]})
    assert repeated.status_code == 200, repeated.text
    assert len(seeded_db.scalars(select(AuditLog).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == order.order_no)).all()) == 2
    replace = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "parties": [
        {"order_id": order.id, "entity_type": "customer", "entity_id": customers[0].id, "role": "SELLER", "operation": "add"},
        {"order_id": order.id, "entity_type": "customer", "entity_id": customers[0].id, "role": "SELLER", "operation": "remove"},
        {"order_id": order.id, "entity_type": "customer", "entity_id": customers[0].id, "role": "SELLER", "operation": "add"},
    ]})
    assert replace.status_code == 200, replace.text
    assert seeded_db.scalar(select(OrderCustomerRole.id).where(OrderCustomerRole.order_id == order.id, OrderCustomerRole.customer_id == customers[0].id)) is not None


def test_party_batch_rejects_other_order_and_rolls_back(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="party-batch-rollback", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    other_account = create_account(seeded_db, game_account="party-batch-foreign", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    customer = create_customer(seeded_db, display_name="参与方回滚", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, customer_roles=[(customer.id, "SELLER")])
    other = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
    order_id, other_id, customer_id = order.id, other.id, customer.id
    seeded_db.commit()

    def transactional_db():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise

    seeded_client.app.dependency_overrides[get_db] = transactional_db
    try:
        response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [], "parties": [
            {"order_id": order_id, "entity_type": "customer", "entity_id": customer_id, "role": "SELLER", "operation": "remove"},
            {"order_id": other_id, "entity_type": "customer", "entity_id": customer_id, "role": "SELLER", "operation": "remove"},
        ]})
    finally:
        seeded_client.app.dependency_overrides.pop(get_db, None)
    assert response.status_code == 404, response.text
    seeded_db.expire_all()
    assert seeded_db.scalar(select(OrderCustomerRole.id).where(OrderCustomerRole.order_id == order_id, OrderCustomerRole.customer_id == customer_id)) is not None
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_type == "order_participant", AuditLog.entity_id == order.order_no)) is None


@pytest.mark.parametrize("kind", ["orders", "parties"])
def test_cross_order_edit_rejected_without_locking_other_order(seeded_client, seeded_db, headers, kind):
    account = create_account(seeded_db, game_account=f"cross-lock-{kind}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    other = create_order(seeded_db, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest")
    order_id, other_id = order.id, other.id
    seeded_db.commit()
    item = ({"order_id": other_id, "note": "非法修改", "expected": {"note": None}} if kind == "orders" else
            {"order_id": other_id, "entity_type": "customer", "entity_id": 1, "role": "SELLER", "operation": "remove"})
    locks = []

    def capture(conn, cursor, statement, parameters, context, executemany):
        sql = " ".join(statement.lower().split())
        if "from orders" in sql and "for update" in sql:
            locks.append(parameters)

    connection = seeded_db.connection()
    sqlalchemy_event.listen(connection, "before_cursor_execute", capture)
    try:
        response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [], kind: [item]})
    finally:
        sqlalchemy_event.remove(connection, "before_cursor_execute", capture)
    assert response.status_code == 404
    assert all(other_id not in values.values() for values in locks)


@pytest.mark.parametrize("kind", ["events", "cashflows"])
def test_cross_order_detail_edit_does_not_lock_foreign_record(seeded_client, seeded_db, headers, kind):
    target_account = create_account(seeded_db, game_account=f"detail-lock-target-{kind}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    other_account = create_account(seeded_db, game_account=f"detail-lock-other-{kind}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=target_account.id)
    other = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
    event, flow = post_event(seeded_db, other.id, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
    order_id = order.id
    item = ({"id": event.id, "expected_amount": "100", "amount": "100"} if kind == "events" else
            {"flow_no": flow.flow_no, "expected": {}})
    seeded_db.commit()
    locked_rows = []
    table = "order_events" if kind == "events" else "cashflow"

    def capture(conn, cursor, statement, parameters, context, executemany):
        sql = " ".join(statement.lower().split())
        if f"from {table} " in sql and "for update" in sql:
            locked_rows.append(cursor.rowcount)

    connection = seeded_db.connection()
    sqlalchemy_event.listen(connection, "after_cursor_execute", capture)
    try:
        response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [], kind: [item]})
    finally:
        sqlalchemy_event.remove(connection, "after_cursor_execute", capture)
    assert response.status_code == 404
    assert locked_rows == [0]


def test_execution_edit_enforces_required_account_custom_fields(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="required-account-field", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    create_order_form_field(seeded_db, order_type_code="HS", field_key="rank", label="等级",
                            field_type="NUMBER", section="ACCOUNT_PRODUCT", required=True, actor="pytest")
    account.form_extra = {"rank": 3}
    seeded_db.commit()
    url = f"/api/orders/{order.id}/execution-edit"
    missing = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {"extra_values": {"rank": None}}, "expected_profile": {"extra_values": {"rank": 3}}})
    assert missing.status_code == 422, missing.text
    saved = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {"extra_values": {"rank": 12}}, "expected_profile": {"extra_values": {"rank": 3}}})
    assert saved.status_code == 200, saved.text
    assert seeded_db.get(Account, account.id).form_extra["rank"] == 12


def test_execution_edit_uses_inventory_edit_fields_without_blocking_quick_actions(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="inventory-edit-fields", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    create_order_form_field(seeded_db, order_type_code="INVEDIT", field_key="check_note", label="核对凭据",
                            required=True, actor="pytest")
    seeded_db.commit()
    url = f"/api/orders/{order.id}/execution-edit"
    quick = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {"account_description": "运营描述"}, "expected_profile": {"account_description": None},
        "new_events": [{"operation_type": "DESCRIPTION", "occurred_at": "2026-10-02T11:00:00", "operator_user_ids": [1]}]})
    assert quick.status_code == 200, quick.text
    for profile in ({"game_account": "inventory-edit-fields"}, {"game_account": "inventory-edit-fields", "form_extra": {}}):
        expected = {"game_account": "inventory-edit-fields", **({"form_extra": {}} if "form_extra" in profile else {})}
        missing = seeded_client.patch(url, headers=headers, json={"events": [], "profile": profile, "expected_profile": expected})
        assert missing.status_code == 422, missing.text
        assert "核对凭据" in missing.text
    saved = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {
        "game_account": "inventory-edit-fields", "form_extra": {"check_note": "凭据A"},
    }, "expected_profile": {"game_account": "inventory-edit-fields", "form_extra": {"check_note": None}}})
    assert saved.status_code == 200, saved.text
    assert seeded_db.get(Account, account.id).form_extra["check_note"] == "凭据A"


def test_execution_edit_saves_more_than_twenty_operations(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="many-operations", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "new_events": [{"operation_type": "DESCRIPTION", "occurred_at": f"2026-10-02T11:{minute:02d}:00", "operator_user_ids": [1]} for minute in range(21)],
    })
    assert response.status_code == 200, response.text
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE")).all()
    assert len(events) == 21


def test_new_operation_requires_event_permission(seeded_client, seeded_db):
    from app.business.orders.routers.order_execution_router import edit_order_detail
    from app.core.security import CurrentUser, PERM_ORDER_UPDATE
    account = create_account(seeded_db, game_account="profile-operation-permission", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    user = CurrentUser(id=1, username="admin", permissions=frozenset({PERM_ORDER_UPDATE}), owner_scope="ALL")
    seeded_client.app.dependency_overrides[edit_order_detail.dependency] = lambda: user
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", json={"events": [], "new_events": [{"operation_type": "DESCRIPTION", "occurred_at": "2026-10-02T11:00:00", "operator_user_ids": [1]}]})
        assert response.status_code == 403, response.text
        assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE")) is None
    finally:
        seeded_client.app.dependency_overrides.pop(edit_order_detail.dependency, None)


def test_profile_and_operation_share_one_transaction(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="profile-operation-atomic", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    account_id, order_id = account.id, order.id
    seeded_db.commit()
    def transactional_db():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise
    seeded_client.app.dependency_overrides[get_db] = transactional_db
    payload = {"profile": {"account_description": "新描述"}, "expected_profile": {"account_description": None}, "events": [], "new_events": [{"operation_type": "DESCRIPTION", "occurred_at": "2026-10-02T11:00:00", "operator_user_ids": [999999999]}]}
    failed = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json=payload)
    assert failed.status_code in (400, 422), failed.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account_id).account_description != "新描述"
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "OPERATE")) is None
    payload["new_events"][0]["operator_user_ids"] = [1]
    success = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json=payload)
    assert success.status_code == 200, success.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account_id).account_description == "新描述"
    assert seeded_db.scalar(select(OrderEvent.id).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "OPERATE"))






























def test_order_edit_updates_event_flow_and_cost_without_changing_time(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-inventory", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    original_time = event.occurred_on
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100.00", "amount": "150.00", "note": "修改", "expected": event_original(seeded_db, event.id, 'note')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("150")
    edited = seeded_db.get(OrderEvent, event.id)
    assert edited.amount == Decimal("150") and edited.note == "修改" and edited.occurred_on == original_time
    flows = seeded_db.scalars(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
    )).all()
    assert len(flows) == 1 and flows[0].amount == Decimal("150") and flows[0].occurred_on == original_time
    assert seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "inventory_event_edit", AuditLog.entity_id == str(event.id))) is not None


@pytest.mark.parametrize("edit", ["amount", "time", "operator", "note"])
@pytest.mark.parametrize("entry", ["event", "cashflow"])
def test_multi_flow_event_edit_preserves_each_linked_flow(seeded_client, seeded_db, headers, edit, entry):
    from app.finance.cashflow.writes.create import create_cashflow

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"multi-flow-{edit}-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    action, _ = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
    first = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    second = create_cashflow(seeded_db, pool_id=first.pool_id, occurred_on=day, direction="OUT", category=first.category,
                             amount="30", actor="pytest", order_id=order.id, source_type="ORDER_EVENT", source_id=action.event_no)
    event_id, order_id, first_id, second_id, flow_no = action.id, order.id, first.id, second.id, first.flow_no
    original_event_time, original_flow_time = action.posted_at, first.created_at
    seeded_db.commit()
    change = {"amount": "120"} if edit == "amount" else ({"occurred_at": "2026-10-02T12:00:00"} if edit == "time" else ({"operator_user_ids": [1]} if edit == "operator" else {"note": "核对备注"}))
    event_item = {"id": event_id, "expected_amount": "100", "amount": "100", **change}
    event_fields = [field for field in change if field != "amount"]
    if event_fields:
        event_item["expected"] = event_original(seeded_db, event_id, *event_fields)
    flow_item = {"flow_no": flow_no, **change, "expected": _cashflow_original(first, *change)}
    response = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers,
                                   json={"events": [event_item] if entry == "event" else [],
                                         "cashflows": [flow_item] if entry == "cashflow" else []})
    if edit == "note":
        assert response.status_code == 200, response.text
        seeded_db.expire_all()
        target = seeded_db.get(OrderEvent, event_id) if entry == "event" else seeded_db.get(Cashflow, first_id)
        assert target.note == "核对备注"
        assert seeded_db.get(Cashflow, second_id).note != "核对备注"
        return
    # 普通流水的操作人只属于该流水，不会同步事件，因此可单独编辑。
    if entry == "cashflow" and edit == "operator":
        assert response.status_code == 200, response.text
        seeded_db.expire_all()
        assert seeded_db.get(Cashflow, first_id).operator_user_ids == [1]
        assert not seeded_db.get(Cashflow, second_id).operator_user_ids
        return
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event_id).amount == Decimal("100")
    assert seeded_db.get(OrderEvent, event_id).posted_at == original_event_time
    assert seeded_db.get(Cashflow, first_id).amount == Decimal("100")
    assert seeded_db.get(Cashflow, first_id).created_at == original_flow_time
    assert seeded_db.get(Cashflow, second_id).amount == Decimal("30")


def test_batch_amount_edits_check_financial_dependencies_in_two_queries_per_event(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="batch-edit-query-count", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    sell, _ = post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    statements = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        sql = statement.lower()
        if sql.lstrip().startswith("select") and any(f"from {name}" in sql for name in ("installments", "rebate_records", "reconciliations")):
            statements.append(sql)

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [
            {"id": buy.id, "expected_amount": "100", "amount": "120"},
            {"id": sell.id, "expected_amount": "200", "amount": "220"},
        ]})
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    assert len(statements) <= 4
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("120")
    assert seeded_db.get(OrderEvent, buy.id).amount == Decimal("120")
    assert seeded_db.get(OrderEvent, sell.id).amount == Decimal("220")


def test_batch_amount_edit_rolls_back_when_later_event_is_stale(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="batch-edit-stale", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    sell, _ = post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    buy_flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == buy.event_no))
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [
        {"id": buy.id, "expected_amount": "100", "amount": "120"},
        {"id": sell.id, "expected_amount": "199", "amount": "220"},
    ]})
    assert response.status_code == 409, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("100")
    assert seeded_db.get(OrderEvent, buy.id).amount == Decimal("100")
    assert seeded_db.get(OrderEvent, sell.id).amount == Decimal("200")
    assert seeded_db.get(Cashflow, buy_flow.id).amount == Decimal("100")


def test_reversal_error_precedes_installment_error(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-conflict-priority", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    reversal = OrderEvent(event_no="TEST-EDIT-REVERSAL", order_id=order.id, event_type="CANCEL", amount=0, occurred_on=date(2026, 10, 1), offset_event_id=buy.id, is_posted=True, created_by="pytest", updated_by="pytest")
    installment = Installment(inst_no="TEST-EDIT-INSTALLMENT", order_id=order.id, contract_type="STOCK_SALE", periods=1, created_by="pytest", updated_by="pytest")
    seeded_db.add_all([reversal, installment])
    seeded_db.commit()
    payload = {"events": [{"id": buy.id, "expected_amount": "100", "amount": "120"}]}
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 422, response.text
    assert "已冲销或被冲销" in response.text
    seeded_db.delete(reversal)
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 422, response.text
    assert "关联分期" in response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("100")
    assert seeded_db.get(OrderEvent, buy.id).amount == Decimal("100")


def test_reconciliation_committed_after_dependency_check_keeps_historical_value(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-concurrent-reconciliation", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == buy.event_no))
    inserted = False

    def commit_reconciliation(_conn, _cursor, statement, _parameters, _context, _executemany):
        nonlocal inserted
        sql = statement.lower()
        if inserted or not ("from installments" in sql and "from rebate_records" in sql):
            return
        inserted = True
        with Session(seeded_db.get_bind()) as concurrent:
            concurrent.add(Reconciliation(pool_id=flow.pool_id, reconciled_on=date(2026, 10, 1), account_label="concurrent",
                system_balance=0, statement_balance=0, difference=0, status="OPEN", unmatched_flow_ids=[],
                created_by="pytest", updated_by="pytest"))
            concurrent.commit()

    sqlalchemy_event.listen(seeded_db.get_bind(), "after_cursor_execute", commit_reconciliation)
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
            json={"events": [{"id": buy.id, "expected_amount": "100", "amount": "120"}]})
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "after_cursor_execute", commit_reconciliation)
    assert inserted
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("120")
    assert seeded_db.get(OrderEvent, buy.id).amount == Decimal("120")
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("120")
    assert seeded_db.scalar(select(Reconciliation).where(Reconciliation.account_label == "concurrent")).system_balance == 0


def test_operator_with_order_update_can_save_order_detail(seeded_client, seeded_db, operator_headers):
    from app.core.security import DEV_USERS

    account = create_account(seeded_db, game_account="operator-detail-edit", business_mode="SELF", inventory_type="RECOVERY", actor="operator")
    order = create_order(
        seeded_db,
        order_type="HS",
        trade_date=date(2026, 10, 1),
        actor="operator",
        account_id=account.id,
        owner_id=DEV_USERS["operator"].id,
        user=DEV_USERS["operator"],
    )
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=operator_headers,
        json={"profile": {"game_account": "operator-detail-edited"}, "expected_profile": {"game_account": "operator-detail-edit"}, "events": []},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).game_account == "operator-detail-edited"


def test_profile_edits_merge_different_fields_and_reject_stale_same_field(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="profile-concurrent", business_mode="SELF", inventory_type="RECOVERY",
                             account_description="原描述", note="原备注", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()
    url = f"/api/orders/{order.id}/execution-edit"
    first = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {"account_description": "甲修改"},
                                "expected_profile": {"account_description": "原描述"}})
    assert first.status_code == 200, first.text
    second = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {"note": "乙修改"},
                                 "expected_profile": {"note": "原备注"}})
    assert second.status_code == 200, second.text
    stale = seeded_client.patch(url, headers=headers, json={"events": [], "profile": {"account_description": "丙修改"},
                                "expected_profile": {"account_description": "原描述"}})
    assert stale.status_code == 409, stale.text
    assert "原描述" not in stale.text
    seeded_db.expire_all()
    saved = seeded_db.get(Account, account.id)
    assert (saved.account_description, saved.note) == ("甲修改", "乙修改")


def test_profile_edit_validates_current_form_values_without_replacing_untouched_fields(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="profile-form-concurrent", business_mode="SELF", inventory_type="RECOVERY",
                             note="旧备注", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    create_order_form_field(seeded_db, order_type_code="INVEDIT", field_key="check_note", label="核对凭据",
                            required=True, actor="pytest")
    account.form_extra = {"check_note": "其他人更新的凭据", "legacy": "保留"}
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "profile": {"note": "新备注", "form_extra": {}},
        "expected_profile": {"note": "旧备注", "form_extra": {}},
    })
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).form_extra == {"check_note": "其他人更新的凭据", "legacy": "保留"}
    no_form_patch = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "profile": {"note": "再次修改"}, "expected_profile": {"note": "新备注"},
    })
    assert no_form_patch.status_code == 200, no_form_patch.text


@pytest.mark.parametrize("same_field", [True, False])
def test_concurrent_profile_edits_check_after_obtaining_locks(v1_engine, same_field):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from uuid import uuid4
    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from app.business.shared.order_detail.editing.editor import edit_execution_detail
    from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
    from app.core.errors import Conflict
    from app.core.security import DEV_USERS
    from app.domain.base import Base
    from app.settings.field_definitions.seeds import seed_foundation

    database = f"heijin_profile_test_{uuid4().hex}"
    admin = create_engine(v1_engine.url, isolation_level="AUTOCOMMIT")
    with admin.connect() as connection:
        connection.exec_driver_sql(f'CREATE DATABASE "{database}"')
    engine = create_engine(v1_engine.url.set(database=database), pool_size=4)
    try:
        Base.metadata.create_all(engine)
        factory = sessionmaker(bind=engine, autoflush=False)
        with factory() as session:
            seed_foundation(session, actor="pytest", include_example_data=True)
            account = create_account(session, game_account="concurrent-profile", business_mode="SELF", inventory_type="RECOVERY",
                                     account_description="原描述", note="原备注", actor="pytest")
            order = create_order(session, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
            account_id, order_id = account.id, order.id
            session.commit()
        waiting = Event()

        def second_edit():
            with factory() as session:
                assert session.get(Account, account_id).account_description == "原描述"
                connection = session.connection()
                def observe(_conn, _cursor, statement, _parameters, _context, _many):
                    if "from orders" in statement.lower() and "for update" in statement.lower():
                        waiting.set()
                sqlalchemy_event.listen(connection, "before_cursor_execute", observe)
                profile = {"account_description": "乙描述"} if same_field else {"note": "乙备注"}
                expected = {"account_description": "原描述"} if same_field else {"note": "原备注"}
                try:
                    edit_execution_detail(session, order_id, ExecutionEditRequest.model_validate({
                        "events": [], "profile": profile, "expected_profile": expected,
                    }), DEV_USERS["admin"])
                    session.commit()
                    return "saved"
                except Conflict:
                    session.rollback()
                    return "conflict"

        with factory() as first, ThreadPoolExecutor(max_workers=1) as executor:
            edit_execution_detail(first, order_id, ExecutionEditRequest.model_validate({
                "events": [], "profile": {"account_description": "甲描述"},
                "expected_profile": {"account_description": "原描述"},
            }), DEV_USERS["admin"])
            future = executor.submit(second_edit)
            assert waiting.wait(10)
            assert not future.done()
            first.commit()
            assert future.result(timeout=10) == ("conflict" if same_field else "saved")
        with factory() as session:
            saved = session.get(Account, account_id)
            assert saved.account_description == "甲描述"
            assert saved.note == ("原备注" if same_field else "乙备注")
    finally:
        engine.dispose()
        with admin.connect() as connection:
            connection.exec_driver_sql(f'DROP DATABASE "{database}" WITH (FORCE)')
        admin.dispose()


def test_order_edit_saves_profile_and_amount_together(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="before-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"profile": {"game_account": "after-edit"}, "expected_profile": {"game_account": "before-edit"}, "events": [{"id": event.id, "expected_amount": "100", "amount": "150", "note": "ok", "expected": event_original(seeded_db, event.id, 'note')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).game_account == "after-edit"
    assert seeded_db.get(OrderEvent, event.id).amount == Decimal("150")


def test_stale_amount_rejects_whole_edit(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="stale-before", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"profile": {"game_account": "must-not-save"}, "expected_profile": {"game_account": "stale-before"}, "events": [{"id": event.id, "expected_amount": "99", "amount": "150"}]})
    assert response.status_code == 409
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).game_account == "stale-before"
    assert seeded_db.get(OrderEvent, event.id).amount == Decimal("100")


def test_cannot_edit_event_of_another_account(seeded_client, seeded_db, headers):
    first = create_account(seeded_db, game_account="first", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    second = create_account(seeded_db, game_account="second", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    first_order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=first.id)
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=second.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    response = seeded_client.patch(f"/api/orders/{first_order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "150"}]})
    assert response.status_code == 404
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).amount == Decimal("100")


def test_execution_detail_includes_snapshot_codes_with_labels(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="snapshot-code", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.account_snapshot = {"game_type": "OLD_GAME", "game_type_label": "旧游戏", "channel_region": "OLD_REGION", "channel_region_label": "旧渠道"}
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    item = next(item for item in response.json()["orders"] if item["order_id"] == order.id)
    assert (item["game_type_snapshot"], item["game_type_label"]) == ("OLD_GAME", "旧游戏")
    assert (item["channel_region_snapshot"], item["channel_region_label"]) == ("OLD_REGION", "旧渠道")


def test_edit_execution_operator_preserves_time_and_records_actual_editor(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="operator-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    timestamp = event.created_at
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    updated = seeded_db.get(OrderEvent, event.id)
    assert updated.created_by == "pytest" and updated.operator_user_ids == [1, 2] and updated.created_at == timestamp
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "inventory_event_edit", AuditLog.entity_id == str(event.id)))
    assert audit.actor == "admin" and audit.before_json["operator_user_ids"] is None and audit.after_json["operator_user_ids"] == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["orders"][0]["events"][0]
    assert shown["operator_user_ids"] == [1, 2]
    assert shown["operator"] == "种子用户1、种子用户2"
    assert "operator_names" not in shown


def test_edit_event_operator_updates_linked_cashflow_operators(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="sale-operator-flow-sync", business_mode="DISTRIBUTION", inventory_type="PICKUP", actor="pytest")
    order = create_order(seeded_db, order_type="TH", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "SELL"))
    flow = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
    ))
    assert flow is not None

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [{"id": event.id, "expected_amount": "200.00", "amount": "200.00", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == [1, 2]
    assert seeded_db.get(Cashflow, flow.id).operator_user_ids == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["detail_view"]["finance_rows"]
    assert any(row["operator_user_ids"] == [1, 2] for row in shown)


def test_order_detail_edit_updates_cashflow_operators(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-operator-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "operator_user_ids": [1, 2], "expected": _cashflow_original(flow, "operator_user_ids")}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).operator_user_ids == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["detail_view"]["finance_rows"][0]
    assert shown["operator_user_ids"] == [1, 2]


def test_cashflow_edit_rejects_legacy_operator_and_preserves_creator(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="legacy-flow-operator", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    _event, flow = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "operator": "另一个人", "expected": _cashflow_original(flow, "note")}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).created_by == "pytest"


def test_cashflow_edit_requires_original_values(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-requires-original", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    _event, flow = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "note": "新备注"}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).note is None


def test_order_detail_edit_updates_cashflow_amount_and_pool(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-amount-pool-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    target_pool = seeded_db.scalar(select(Pool).where(Pool.id != flow.pool_id, Pool.status == "ACTIVE").order_by(Pool.id))
    assert flow is not None and target_pool is not None

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "88.50", "pool_id": target_pool.id, "expected": _cashflow_original(flow, "amount", "pool_id")}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    edited = seeded_db.get(Cashflow, flow.id)
    assert edited.amount == Decimal("88.50")
    assert edited.pool_id == target_pool.id
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.event_no == edited.source_id))
    assert action.amount == Decimal("88.50")
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("88.50")
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["detail_view"]["finance_rows"][0]
    assert shown["amount"] == "88.50"
    assert shown["pool_id"] == target_pool.id


@pytest.mark.parametrize("target", ["original", "reversal"])
def test_order_detail_rejects_editing_protected_rebate_amount(seeded_client, seeded_db, headers, target):
    from app.finance.rebate.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-reversed-rebate", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    reversal = None
    if target != "rebate":
        # 历史库可能已有旧版产生的返点冲销；新版禁止新建，仍须保护这些凭证。
        reversal = Cashflow(flow_no=f"LEGACY-{target}", pool_id=flow.pool_id, order_id=order.id,
                            occurred_on=day, ledger_type=flow.ledger_type, accounting_attribute="REVERSAL",
                            category="REVERSAL", direction="OUT", amount=flow.amount, source_type="REVERSAL",
                            source_id=flow.flow_no, created_by="pytest", updated_by="pytest")
        seeded_db.add(reversal)
        seeded_db.flush()
    flow_id = flow.id
    reversal_id = reversal.id if reversal is not None else None
    flow_no = reversal.flow_no if target == "reversal" else flow.flow_no
    seeded_db.commit()

    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "amount": "200", "expected": _cashflow_original(reversal if target == "reversal" else flow, "amount")}]})
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow_id).amount == Decimal("100")
    if reversal_id is not None:
        assert seeded_db.get(Cashflow, reversal_id).amount == Decimal("100")


@pytest.mark.parametrize("entry", ["event", "cashflow", "both"])
def test_order_detail_rebate_amount_edit_synchronizes_all_records(seeded_client, seeded_db, headers, entry):
    from app.domain.foundation import AuditLog
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.finance.rebate.rebate_create import create_rebate
    from app.shared.order_amounts import order_cashflow_profit

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-amount-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    rebate_id, event_id, flow_id, flow_no, note = rebate.id, event.id, flow.id, flow.flow_no, flow.note
    seeded_db.commit()
    payload = {"events": [], "cashflows": []}
    if entry in {"event", "both"}:
        payload["events"].append({"id": event_id, "expected_amount": "100", "amount": "125.50", "note": None,
                                  "occurred_at": "2026-10-02T12:34:00", "operator_user_ids": [1], "expected": event_original(seeded_db, event_id, 'note', 'occurred_at', 'operator_user_ids')})
    if entry in {"cashflow", "both"}:
        payload["cashflows"].append({"flow_no": flow_no, "amount": "125.50", "note": note, "expected": _cashflow_original(flow, "amount", "note", "occurred_at", "operator_user_ids"),
                                     "occurred_at": "2026-10-02T12:34:00", "operator_user_ids": [1]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert [seeded_db.get(model, identifier).amount for model, identifier in ((RebateRecord, rebate_id), (OrderEvent, event_id), (Cashflow, flow_id))] == [Decimal("125.50")] * 3
    assert [seeded_db.get(model, identifier).operator_user_ids for model, identifier in ((RebateRecord, rebate_id), (OrderEvent, event_id), (Cashflow, flow_id))] == [[1]] * 3
    assert seeded_db.get(RebateRecord, rebate_id).collected_on == date(2026, 10, 2)
    assert seeded_db.get(OrderEvent, event_id).posted_at.isoformat() == "2026-10-02T12:34:00"
    assert order_cashflow_profit(seeded_db, order.id) == Decimal("125.50")
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "REBATE_UPDATE", AuditLog.entity_id == rebate.rebate_no))
    assert audit is not None and audit.before_json["amount"] == "100.00" and audit.after_json["amount"] == "125.50"


@pytest.mark.parametrize("scenario", ["zero", "conflicting", "stale"])
def test_order_detail_rebate_amount_edit_rejects_invalid_or_conflicting_changes(seeded_client, seeded_db, headers, scenario):
    from app.finance.rebate.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-guard-{scenario}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    payload = {"events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "0" if scenario == "zero" else "125", "expected": _cashflow_original(flow, "amount")}]}
    if scenario == "conflicting":
        payload["events"].append({"id": event.id, "expected_amount": "100", "amount": "150"})
    if scenario == "stale":
        payload["cashflows"][0]["expected"] = {"amount": "90"}
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == (409 if scenario == "stale" else 422), response.text
    seeded_db.expire_all()
    assert [rebate.amount, event.amount, flow.amount] == [Decimal("100.00")] * 3


def test_order_detail_cashflow_amount_can_change_without_rewriting_reconciliation(seeded_client, seeded_db, headers):
    from app.finance.reconciliation.create import create_reconciliation

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-reconciled-flow", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    action, _ = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    recon = create_reconciliation(seeded_db, pool_id=flow.pool_id, reconciled_on=day, account_label="已核对",
                                  statement_balance="0", reason="核对", actor="admin")
    action_id, flow_id, flow_no, recon_id = action.id, flow.id, flow.flow_no, recon.id
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "amount": "200", "expected": _cashflow_original(flow, "amount")}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, action_id).amount == Decimal("200")
    assert seeded_db.get(Cashflow, flow_id).amount == Decimal("200")
    snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon_id))
    assert seeded_db.get(Reconciliation, recon_id).system_balance == snapshot.balance == Decimal("-100")


def test_order_detail_cannot_move_deposit_flow_to_another_pool(seeded_client, seeded_db, headers):
    from app.domain.trade_models.deposit_rebate import Deposit
    from app.finance.deposits.writes import create_deposit

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-deposit-pool", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    target = seeded_db.scalar(select(Pool).where(Pool.id != pool.id, Pool.status == "ACTIVE").order_by(Pool.id))
    deposit = create_deposit(seeded_db, counterparty_id=deposit_counterparty(seeded_db), pool_id=pool.id, source_order_id=order.id, amount="100", paid_on=day, actor="admin")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "DEPOSIT", Cashflow.source_id == str(deposit.id)))
    deposit_id, flow_id, flow_no, pool_id = deposit.id, flow.id, flow.flow_no, pool.id
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "pool_id": target.id, "expected": _cashflow_original(flow, "pool_id")}]})
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Deposit, deposit_id).pool_id == pool_id
    assert seeded_db.get(Cashflow, flow_id).pool_id == pool_id


@pytest.mark.parametrize("reconciled", [False, True])
def test_order_detail_manual_cashflow_edit_keeps_reconciliation_snapshot(seeded_client, seeded_db, headers, reconciled):
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.reconciliation.create import create_reconciliation

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-manual-flow-{reconciled}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    pool = seeded_db.scalar(select(Pool).where(Pool.code == "pool_01"))
    flow = create_cashflow(seeded_db, pool_id=pool.id, occurred_on=day, direction="IN", category="OTHER", amount="100", order_id=order.id, actor="pytest")
    recon = None
    if reconciled:
        recon = create_reconciliation(seeded_db, pool_id=pool.id, reconciled_on=day, account_label="已核对",
                                      statement_balance="0", reason="核对", actor="admin")
    recon_id = recon.id if recon is not None else None
    flow_id, flow_no = flow.id, flow.flow_no
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
                                   json={"events": [], "cashflows": [{"flow_no": flow_no, "amount": "200", "expected": _cashflow_original(flow, "amount")}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow_id).amount == Decimal("200")
    if recon_id is not None:
        snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon_id))
        assert seeded_db.get(Reconciliation, recon_id).system_balance == snapshot.balance == Decimal("100")


@pytest.mark.parametrize("original_day,new_day", [(1, 4), (4, 1)])
@pytest.mark.parametrize("order_type,business_mode,inventory_type", [("HS", "SELF", "RECOVERY"), ("TH", "DISTRIBUTION", "PICKUP")])
def test_event_date_can_move_across_reconciliation_without_rewriting_snapshot(seeded_client, seeded_db, headers, original_day, new_day, order_type, business_mode, inventory_type):
    from app.finance.reconciliation.create import create_reconciliation

    account = create_account(seeded_db, game_account=f"edit-date-reconciliation-{order_type}-{original_day}", business_mode=business_mode, inventory_type=inventory_type, actor="pytest")
    order = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    action, _ = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=date(2026, 10, original_day), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    recon = create_reconciliation(seeded_db, pool_id=flow.pool_id, reconciled_on=date(2026, 10, 3), account_label="已核对",
                                  statement_balance="0", reason="核对", actor="admin")
    event_id, flow_id, account_id, recon_id, original_balance = action.id, flow.id, account.id, recon.id, recon.system_balance
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [
        {"id": event_id, "expected_amount": "100", "amount": "100", "occurred_at": f"2026-10-{new_day:02d}T12:00:00", "expected": event_original(seeded_db, event_id, 'occurred_at')},
    ]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event_id).occurred_on == date(2026, 10, new_day)
    assert seeded_db.get(Cashflow, flow_id).occurred_on == date(2026, 10, new_day)
    assert seeded_db.get(Account, account_id).inventory_entry_at == datetime(2026, 10, new_day, 12, 0)
    snapshot = seeded_db.scalar(select(BalanceSnapshot).where(BalanceSnapshot.reconciliation_id == recon_id))
    assert seeded_db.get(Reconciliation, recon_id).system_balance == snapshot.balance == original_balance


@pytest.mark.parametrize("entry", ["event", "cashflow"])
def test_order_detail_rebate_date_edit_syncs_all_records(seeded_client, seeded_db, headers, entry):
    from app.domain.trade_models.deposit_rebate import RebateRecord
    from app.finance.rebate.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-date-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    rebate_id, event_id, flow_id = rebate.id, action.id, flow.id
    seeded_db.commit()
    when = "2026-10-02T12:00:00"
    payload = ({"events": [{"id": event_id, "expected_amount": "100", "amount": "100", "occurred_at": when, "expected": event_original(seeded_db, event_id, 'occurred_at')}]}
               if entry == "event" else {"events": [], "cashflows": [{"flow_no": flow.flow_no, "occurred_at": when, "expected": _cashflow_original(flow, "occurred_at")}]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(RebateRecord, rebate_id).collected_on == date(2026, 10, 2)
    assert seeded_db.get(OrderEvent, event_id).occurred_on == date(2026, 10, 2)
    assert seeded_db.get(Cashflow, flow_id).occurred_on == date(2026, 10, 2)


@pytest.mark.parametrize("entry", ["event", "cashflow"])
def test_order_detail_rebate_note_and_operators_sync_all_records(seeded_client, seeded_db, headers, entry):
    from app.finance.rebate.rebate_create import create_rebate
    from app.domain.trade_models.deposit_rebate import RebateRecord
    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account=f"edit-rebate-operator-{entry}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    rebate_id, event_id, flow_id, flow_no = rebate.id, event.id, flow.id, flow.flow_no
    seeded_db.commit()
    payload = ({"events": [{"id": event_id, "expected_amount": "100", "amount": "100", "note": "修正说明", "operator_user_ids": [1], "expected": event_original(seeded_db, event_id, 'note', 'operator_user_ids')}]}
               if entry == "event" else {"events": [], "cashflows": [{"flow_no": flow_no, "note": "修正说明", "operator_user_ids": [1], "expected": {"note": flow.note or "", "operator_user_ids": flow.operator_user_ids or []}}]})
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    for model, identifier in ((RebateRecord, rebate_id), (OrderEvent, event_id), (Cashflow, flow_id)):
        row = seeded_db.get(model, identifier)
        assert row.note == "修正说明" and row.operator_user_ids == [1]
    if entry == "cashflow":
        stale = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flow_no, "note": "过期修改", "expected": {"note": "旧备注"}}],
        })
        assert stale.status_code == 409, stale.text
        seeded_db.expire_all()
        assert seeded_db.get(RebateRecord, rebate_id).note == "修正说明"


def test_order_detail_rebate_cashflow_with_missing_link_cannot_be_edited(seeded_client, seeded_db, headers):
    from app.finance.rebate.rebate_create import create_rebate
    account = create_account(seeded_db, game_account="rebate-broken-flow-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=date(2026, 10, 1), actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_id == rebate.rebate_no, OrderEvent.source_type == "REBATE"))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no, Cashflow.source_type == "ORDER_EVENT"))
    flow.source_id = None
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "note": "不应保存", "expected": _cashflow_original(flow, "note")}]})
    assert response.status_code == 422, response.text


def test_batch_cashflow_edits_reuse_locked_order(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-batch-query", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    sell, _ = post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    flows = [seeded_db.scalar(select(Cashflow).where(Cashflow.source_id == event.event_no, Cashflow.source_type == "ORDER_EVENT")) for event in (buy, sell)]
    assert all(flow is not None for flow in flows)
    seeded_db.commit()
    order_queries = []

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        sql = " ".join(statement.lower().split())
        if sql.startswith("select") and "from orders" in sql and "and orders.account_id =" in sql:
            order_queries.append(sql)

    sqlalchemy_event.listen(seeded_db.get_bind(), "before_cursor_execute", capture)
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flows[0].flow_no, "note": "甲", "expected": _cashflow_original(flows[0], "note")}, {"flow_no": flows[1].flow_no, "note": "乙", "expected": _cashflow_original(flows[1], "note")}],
        })
    finally:
        sqlalchemy_event.remove(seeded_db.get_bind(), "before_cursor_execute", capture)
    assert response.status_code == 200, response.text
    assert len(order_queries) == 0
    seeded_db.expire_all()
    assert [seeded_db.get(Cashflow, flow.id).note for flow in flows] == ["甲", "乙"]


def test_cashflow_edit_rejects_missing_order_link(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="cashflow-missing-order", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow.order_id = None
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "cashflows": [{"flow_no": flow.flow_no, "note": "不应保存", "expected": _cashflow_original(flow, "note")}],
    })
    assert response.status_code == 404, response.text


def test_event_cashflow_order_link_migration_backfills_and_rejects_orphans(seeded_db):
    from importlib.util import module_from_spec, spec_from_file_location
    from _repo import REPO_ROOT

    path = REPO_ROOT / "backend/scripts/backfill_event_cashflow_order_id.py"
    spec = spec_from_file_location("event_cashflow_migration", path)
    migration = module_from_spec(spec)
    spec.loader.exec_module(migration)
    account = create_account(seeded_db, game_account="cashflow-migration", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no))
    flow.order_id = None
    seeded_db.flush()
    migration.backfill_event_cashflow_order_id(seeded_db.connection())
    seeded_db.refresh(flow)
    assert flow.order_id == order.id
    other_account = create_account(seeded_db, game_account="cashflow-migration-orphan", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    other_order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
    other_event, _ = post_event(seeded_db, other_order.id, event_type="BUY", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    orphan = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == other_event.event_no))
    flow.order_id = None
    orphan.order_id = None
    orphan.source_id = "missing-event"
    seeded_db.flush()
    with pytest.raises(RuntimeError, match="无法关联订单"):
        with seeded_db.begin_nested():
            migration.backfill_event_cashflow_order_id(seeded_db.connection())
    seeded_db.refresh(flow)
    assert flow.order_id is None


def test_cashflow_batch_cross_order_rejects_and_rolls_back_prior_edit(seeded_client, seeded_db, headers):
    first = create_account(seeded_db, game_account="cashflow-batch-first", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    other = create_account(seeded_db, game_account="cashflow-batch-other", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=first.id)
    other_order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    post_event(seeded_db, other_order.id, event_type="BUY", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
    flows = [seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == item.id)) for item in (order, other_order)]
    assert all(flow is not None for flow in flows)
    ids = [flow.id for flow in flows]
    flow_nos = [flow.flow_no for flow in flows]
    seeded_db.commit()

    def transactional_db():
        try:
            yield seeded_db
            seeded_db.commit()
        except Exception:
            seeded_db.rollback()
            raise

    seeded_client.app.dependency_overrides[get_db] = transactional_db
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
            "events": [], "cashflows": [{"flow_no": flow_nos[0], "amount": "120", "expected": _cashflow_original(flows[0], "amount")}, {"flow_no": flow_nos[1], "amount": "220", "expected": _cashflow_original(flows[1], "amount")}],
        })
    finally:
        seeded_client.app.dependency_overrides.pop(get_db, None)
    assert response.status_code == 404, response.text
    seeded_db.expire_all()
    assert [seeded_db.get(Cashflow, flow_id).amount for flow_id in ids] == [Decimal("100"), Decimal("200")]
    assert seeded_db.scalar(select(AuditLog.id).where(AuditLog.entity_type == "inventory_cashflow_edit", AuditLog.entity_id == flow_nos[0])) is None


def test_cashflow_edit_rejects_invisible_pool(seeded_client, seeded_db):
    from app.business.orders.routers.order_execution_router import edit_order_detail
    from app.core.security import CurrentUser, PERM_ORDER_UPDATE

    account = create_account(seeded_db, game_account="cashflow-hidden-pool", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, owner_id=1)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.order_id == order.id))
    seeded_db.commit()
    user = CurrentUser(id=1, username="restricted", permissions=frozenset({PERM_ORDER_UPDATE}), owner_scope="SELF", pool_ids=frozenset())
    seeded_client.app.dependency_overrides[edit_order_detail.dependency] = lambda: user
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", json={"events": [], "cashflows": [{"flow_no": flow.flow_no, "amount": "120", "expected": _cashflow_original(flow, "amount")}]})
    finally:
        seeded_client.app.dependency_overrides.pop(edit_order_detail.dependency, None)
    assert response.status_code == 404, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("100")


def test_edit_execution_operator_can_clear_all_selected_users(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="clear-event-operators", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    event.operator_user_ids = [1, 2]
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == []


def test_operator_selection_rejects_unknown_users(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="unknown-operator", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [999999], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 422
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids is None


def test_zero_amount_execution_can_change_operators_without_cashflow(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="zero-event", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event = OrderEvent(order_id=order.id, event_no="ZERO-OP-001", event_type="DELIVER", amount=Decimal("0"), portion="GROSS", occurred_on=date(2026, 10, 1), is_posted=True, created_by="pytest", updated_by="pytest")
    seeded_db.add(event)
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "0", "amount": "0", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == [1, 2]


def test_operator_edit_does_not_change_existing_cashflow_amount(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="operator-flow", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    flow = seeded_db.scalar(select(Cashflow).where(
        Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == event.event_no
    ))
    flow.amount = Decimal("90")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Cashflow, flow.id).amount == Decimal("90")


def test_order_detail_edit_can_clear_order_note_and_business_operators(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="clear-order-fields", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.note = "旧备注"
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "orders": [{"order_id": order.id, "form_extra": {"business_responsible_ids": []}, "note": None,
              "expected": {"form_extra": {"business_responsible_ids": (order.form_extra or {}).get("business_responsible_ids")}, "note": "旧备注"}}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    edited = seeded_db.get(Order, order.id)
    assert edited.created_by == "pytest"
    assert edited.form_extra["business_responsible_ids"] == []
    assert edited.note is None


def test_order_detail_edit_updates_inventory_operator_ids(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="inventory-operator-ids", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.form_extra = {"business_responsible_ids": [1]}
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "orders": [{"order_id": order.id, "form_extra": {"business_responsible_ids": [1, 2]}, "expected": {"form_extra": {"business_responsible_ids": [1]}}}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Order, order.id).form_extra["business_responsible_ids"] == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["orders"][0]
    assert shown["operator_user_ids"] == [1, 2]
    assert shown["operator"] == "种子用户1、种子用户2"


@pytest.mark.parametrize(
    ("order_type", "business_mode", "inventory_type", "has_buy_event"),
    [
        ("HS", "SELF", "RECOVERY", True),
        ("TH", "DISTRIBUTION", "PICKUP", True),
        ("DG", "DISTRIBUTION", "CONSIGNMENT", False),
    ],
)
def test_inventory_execution_operator_tracks_business_responsibles(
    seeded_client, seeded_db, headers, order_type, business_mode, inventory_type, has_buy_event
):
    account = create_account(seeded_db, game_account=f"entry-operator-{order_type}", business_mode=business_mode, inventory_type=inventory_type, actor="pytest")
    order = create_order(seeded_db, order_type=order_type, trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.form_extra = {"business_responsible_ids": [1], "delivery_responsible_ids": [2]}
    seeded_db.flush()
    if has_buy_event:
        event, _ = post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest", operator_user_ids=[2])
    seeded_db.commit()

    def inbound():
        response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
        assert response.status_code == 200, response.text
        return next(row for row in response.json()["detail_view"]["execution_rows"] if row["category"] == "INBOUND")

    assert inbound()["operator"] == "种子用户1"
    assert inbound()["operator_user_ids"] == [1]
    edited = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "orders": [{"order_id": order.id, "form_extra": {"business_responsible_ids": [1, 2]}, "expected": {"form_extra": {"business_responsible_ids": [1]}}}]},
    )
    assert edited.status_code == 200, edited.text
    assert inbound()["operator"] == "种子用户1、种子用户2"
    assert inbound()["operator_user_ids"] == [1, 2]
    if has_buy_event:
        seeded_db.refresh(event)
        assert event.operator_user_ids == [2]


def test_order_detail_edit_rejects_unknown_inventory_operator(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="invalid-inventory-operator", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.form_extra = {"business_responsible_ids": [1]}
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "orders": [{"order_id": order.id, "form_extra": {"business_responsible_ids": [999999]}, "expected": {"form_extra": {"business_responsible_ids": [1]}}}]},
    )

    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Order, order.id).form_extra["business_responsible_ids"] == [1]


def test_order_detail_does_not_use_creator_as_inventory_operator(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="no-inventory-operator", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()

    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)

    assert detail.status_code == 200
    assert detail.json()["orders"][0]["operator"] == "-"


def test_order_note_edit_rejects_stale_original(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="stale-order-note", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, note="原备注")
    seeded_db.commit()
    url = f"/api/orders/{order.id}/execution-edit"
    def save(note):
        return seeded_client.patch(url, headers=headers, json={"events": [], "orders": [{"order_id": order.id, "note": note, "expected": {"note": "原备注"}}]})
    assert save("甲修改").status_code == 200
    conflict = save("乙修改")
    assert conflict.status_code == 409, conflict.text
    seeded_db.refresh(order)
    assert order.note == "甲修改"


@pytest.mark.parametrize("kind", ["event", "cashflow"])
def test_execution_edit_rejects_stale_record_note(seeded_client, seeded_db, headers, kind):
    account = create_account(seeded_db, game_account=f"stale-{kind}-note", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, flow = post_event(seeded_db, order.id, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest", note="原备注")
    seeded_db.commit()
    def save(note):
        item = {"note": note, "expected": {"note": "原备注"}}
        payload = {"events": [], "cashflows": []}
        if kind == "event":
            payload["events"] = [{**item, "id": event.id, "expected_amount": "100", "amount": "100"}]
        else:
            payload["cashflows"] = [{**item, "flow_no": flow.flow_no}]
        return seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json=payload)
    first = save("甲修改")
    assert first.status_code == 200, first.text
    second = save("乙修改")
    assert second.status_code == 409, second.text
    seeded_db.refresh(event if kind == "event" else flow)
    assert (event if kind == "event" else flow).note == "甲修改"


def test_reversed_rebate_event_rejects_note_edit(seeded_client, seeded_db, headers):
    from app.finance.rebate.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="reversed-rebate-note", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    seeded_db.add(Cashflow(flow_no="LEGACY-NOTE-REVERSAL", pool_id=flow.pool_id, order_id=order.id,
                           occurred_on=day, ledger_type=flow.ledger_type, accounting_attribute="REVERSAL",
                           category="REVERSAL", direction="OUT", amount=flow.amount, source_type="REVERSAL",
                           source_id=flow.flow_no, created_by="pytest", updated_by="pytest"))
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers,
        json={"events": [{"id": action.id, "expected_amount": "100", "amount": "100", "note": "修改备注", "expected": event_original(seeded_db, action.id, "note")}]})
    assert response.status_code == 422, response.text
    assert "已冲销的返点不能编辑" in response.text


def test_rebate_event_validation_checks_reversal_once(seeded_db):
    from app.business.shared.order_detail.editing.events import validate_event_edits
    from app.business.shared.order_detail.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser
    from app.finance.rebate.rebate_create import create_rebate

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="rebate-reversal-query", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    rebate = create_rebate(seeded_db, source_order_id=order.id, rebate_type="BUY", amount="100", collected_on=day, actor="pytest")
    action = seeded_db.scalar(select(OrderEvent).where(OrderEvent.source_type == "REBATE", OrderEvent.source_id == rebate.rebate_no))
    payload = ExecutionEditRequest(events=[{"id": action.id, "expected_amount": "100", "amount": "125"}])
    queries = []
    def capture(_conn, _cursor, statement, params, _context, _many):
        if isinstance(params, dict) and "REVERSAL" in params.values() and "cashflow.source_id" in statement:
            queries.append(statement)
    connection = seeded_db.connection()
    sqlalchemy_event.listen(connection, "before_cursor_execute", capture)
    try:
        validate_event_edits(seeded_db, account, order.id, payload, CurrentUser.build(id=1, username="admin", roles=["ADMIN"]))
    finally:
        sqlalchemy_event.remove(connection, "before_cursor_execute", capture)
    assert len(queries) == 1
