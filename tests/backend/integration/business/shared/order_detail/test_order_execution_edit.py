"""API-01 订单详情编辑接口的账号、事件与资金契约。"""

from integration.shared.deposit_test_data import deposit_counterparty

from datetime import date, datetime
from decimal import Decimal
import pytest
from integration.shared.execution_snapshot import event_original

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
    from app.business.orders.editing.events import validate_event_edits
    from app.business.orders.editing.schemas import ExecutionEditRequest
    from app.core.security import CurrentUser
    from app.domain.users import Team, User
    from app.shared.team_scope import bind_team
    from app.settings.field_definitions.seeds import seed_foundation

    team = Team(code="EVENT_SCOPE", name="事件编辑范围校验")
    seeded_db.add(team)
    seeded_db.flush()
    owner = seeded_db.get(User, 2)
    owner.role = "OPERATOR"
    owner.team_ids = [team.id]
    seeded_db.flush()
    bind_team(seeded_db, team.id)
    seed_foundation(seeded_db)
    account = create_account(seeded_db, game_account="event-batch-scope", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, form_extra={"business_responsible_ids": [owner.id]})
    events = [OrderEvent(event_no=f"batch-event-{index}", order_id=order.id, event_type="OPERATE", amount=0,
                         occurred_on=date(2026, 10, 1), is_posted=True, created_by="pytest", updated_by="pytest") for index in (1, 2)]
    seeded_db.add_all(events)
    seeded_db.flush()
    payload = ExecutionEditRequest(events=[{"id": item.id, "amount": "0", "expected_amount": "0"} for item in events])
    user = CurrentUser.build(id=owner.id, username=owner.username, roles=["OPERATOR"], owner_scope="TEAM", team_ids=[team.id])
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


def test_profile_edit_requires_original_values(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="profile-requires-original", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, _flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest", note="原备注")
    seeded_db.commit()
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [{"id": event.id, "expected_amount": "100", "amount": "100", **change}],
    })
    assert response.status_code == 422, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).note == "原备注"
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == [1]


@pytest.mark.parametrize("kind", ["event", "cashflow"])
def test_execution_edit_rejects_incomplete_expected_fields(seeded_client, seeded_db, headers, kind):
    account = create_account(seeded_db, game_account=f"partial-snapshot-{kind}", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest", note="原备注")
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
    assert target.operator_user_ids == [1]


def test_stale_quick_profile_does_not_create_operation(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="stale-quick-profile", business_mode="SELF", inventory_type="RECOVERY", account_description="其他人修改", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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


@pytest.mark.parametrize(("entity_type", "role"), [("customer", "BUYER"), ("counterparty", "PEER")])
def test_order_party_edit_requires_link_and_read_permissions(seeded_client, seeded_db, monkeypatch, entity_type, role):
    """详情增删参与方与台账补关联使用同一权限，普通备注不受影响。"""
    from app.core.security import CurrentUser
    from app.customers.counterparty.counterparties import create_counterparty
    from app.domain.parties import OrderCounterpartyRole
    from app.settings.auth.session import get_current_user

    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 10, 1), actor="pytest",
                         account_snapshot={"game_account": "party-edit-permissions"})
    if entity_type == "customer":
        party = create_customer(seeded_db, display_name="买家", actor="pytest")
        model = OrderCustomerRole
    else:
        party = create_counterparty(seeded_db, display_name="供货方", type="PEER", actor="pytest")
        model = OrderCounterpartyRole
    item = {"order_id": order.id, "entity_type": entity_type, "role": role, "entity_id": party.id}
    path = f"/api/orders/{order.id}/execution-edit"
    linked = select(model.id).where(model.order_id == order.id, model.role == role)
    seeded_db.commit()

    def edit(permissions, **payload):
        user = CurrentUser(id=9, username="operator", owner_scope="ALL",
                           permissions=frozenset({"order.update", "order.read", *permissions}))
        monkeypatch.setitem(seeded_client.app.dependency_overrides, get_current_user, lambda: user)
        return seeded_client.patch(path, json={"events": [], **payload})

    result = edit([], orders=[{"order_id": order.id, "note": "只改备注", "expected": {"note": None}}])
    assert result.status_code == 200 and order.note == "只改备注"
    link, read = f"order.link.{entity_type}", f"{entity_type}.read"
    for operation in ("add", "remove"):
        changes = [{**item, "operation": operation}]
        for partial in ([link], [read]):
            response = edit(partial, parties=changes)
            assert response.status_code == 403, response.text
            assert (seeded_db.scalar(linked) is None) == (operation == "add")
        response = edit([link, read], parties=changes)
        assert response.status_code == 200, response.text
        assert (seeded_db.scalar(linked) is not None) == (operation == "add")


def test_batch_party_edits_reuse_locked_order(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="party-batch-lock", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    customers = [create_customer(seeded_db, display_name=f"参与方{index}", actor="pytest") for index in range(2)]
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id,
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, customer_roles=[(customer.id, "SELLER")])
    other = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    other = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="DG", trade_date=date(2026, 10, 1), actor="pytest")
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=target_account.id)
    other = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=other_account.id)
    event, flow = post_event(seeded_db, other.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest")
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={
        "events": [], "new_events": [{"operation_type": "DESCRIPTION", "occurred_at": f"2026-10-02T11:{minute:02d}:00", "operator_user_ids": [1]} for minute in range(21)],
    })
    assert response.status_code == 200, response.text
    events = seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order.id, OrderEvent.event_type == "OPERATE")).all()
    assert len(events) == 21


def test_responsible_link_requires_order_update_permission(seeded_client, seeded_db):
    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user

    account = create_account(seeded_db, game_account="responsible-link-permission", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()
    user = CurrentUser(id=1, username="reader", permissions=frozenset(), owner_scope="ALL")
    seeded_client.app.dependency_overrides[get_current_user] = lambda: user
    try:
        response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", json={
            "events": [], "orders": [{"order_id": order.id, "expected": {"form_extra": {"business_responsible_ids": None}},
                                      "form_extra": {"business_responsible_ids": [1]}}],
        })
        assert response.status_code == 403, response.text
        seeded_db.expire_all()
        assert seeded_db.get(Order, order.id).business_operator_ids == [1]
    finally:
        seeded_client.app.dependency_overrides.pop(get_current_user, None)


def test_new_operation_requires_event_permission(seeded_client, seeded_db):
    from app.business.orders.routers.order_execution_router import edit_order_detail
    from app.core.security import CurrentUser, PERM_ORDER_UPDATE
    account = create_account(seeded_db, game_account="profile-operation-permission", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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


def test_order_edit_updates_profile_event_flow_and_cost(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-inventory", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    original_time = event.occurred_on
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"profile": {"game_account": "after-edit"}, "expected_profile": {"game_account": "edit-inventory"}, "events": [{"id": event.id, "expected_amount": "100.00", "amount": "150.00", "note": "修改", "expected": event_original(seeded_db, event.id, 'note')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).game_account == "after-edit"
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
    action, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    sell, _ = post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("200"), occurred_on=date(2026, 10, 1), actor="pytest")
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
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
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(Account, account.id).cost_amount == Decimal("120")
    assert seeded_db.get(OrderEvent, buy.id).amount == Decimal("120")
    assert seeded_db.scalar(select(Cashflow.amount).where(Cashflow.source_id == buy.event_no)) == 120


def test_reconciliation_committed_after_dependency_check_keeps_historical_value(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="edit-concurrent-reconciliation", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == buy.event_no))
    inserted = False

    def commit_reconciliation(_conn, _cursor, statement, _parameters, _context, _executemany):
        nonlocal inserted
        sql = statement.lower()
        if inserted or not ("from order_events" in sql and "order_events.offset_event_id =" in sql and "exists" in sql):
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
        form_extra={"business_responsible_ids": [DEV_USERS["operator"].id]},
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    from app.business.orders.editing.editor import edit_execution_detail
    from app.business.orders.editing.schemas import ExecutionEditRequest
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
            from app.domain.users import User
            session.add(User(id=1, username="pytest", display_name="测试", password_hash="test", role="ADMIN"))
            session.flush()
            account = create_account(session, game_account="concurrent-profile", business_mode="SELF", inventory_type="RECOVERY",
                                     account_description="原描述", note="原备注", actor="pytest")
            order = create_order(session, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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


def test_stale_amount_rejects_whole_edit(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="stale-before", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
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
    first_order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=first.id)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=second.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    response = seeded_client.patch(f"/api/orders/{first_order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "150"}]})
    assert response.status_code == 404
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).amount == Decimal("100")


def test_execution_detail_includes_snapshot_codes_with_labels(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="snapshot-code", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.account_snapshot = {"game_type": "OLD_GAME", "game_type_label": "旧游戏", "channel_region": "OLD_REGION", "channel_region_label": "旧渠道"}
    seeded_db.commit()
    response = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert response.status_code == 200, response.text
    item = next(item for item in response.json()["orders"] if item["order_id"] == order.id)
    assert (item["game_type_snapshot"], item["game_type_label"]) == ("OLD_GAME", "旧游戏")
    assert (item["channel_region_snapshot"], item["channel_region_label"]) == ("OLD_REGION", "旧渠道")


def test_edit_execution_operator_set_and_clear_with_audit(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="operator-edit", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    timestamp = event.created_at
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [1, 2], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    updated = seeded_db.get(OrderEvent, event.id)
    assert updated.created_by == "pytest" and updated.operator_user_ids == [1, 2] and updated.created_at == timestamp
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.entity_type == "inventory_event_edit", AuditLog.entity_id == str(event.id)))
    assert audit.actor == "admin" and audit.before_json["operator_user_ids"] == [1] and audit.after_json["operator_user_ids"] == [1, 2]
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)
    assert detail.status_code == 200
    shown = detail.json()["orders"][0]["events"][0]
    assert shown["operator_user_ids"] == [1, 2]
    assert shown["operator"] == "种子用户1、种子用户2"
    assert "operator_names" not in shown

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]},
    )

    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == []


def test_order_detail_cannot_move_deposit_flow_to_another_pool(seeded_client, seeded_db, headers):
    from app.domain.trade_models.deposit_rebate import Deposit
    from app.finance.deposits.writes import create_deposit

    day = date(2026, 10, 1)
    account = create_account(seeded_db, game_account="edit-deposit-pool", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest", account_id=account.id)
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


@pytest.mark.parametrize("action", ["DELIVER", "CANCEL"])
def test_edited_delivery_or_cancellation_time_in_ledger_and_detail(seeded_client, seeded_db, headers, action):
    day = date(2026, 12, 1)
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=day, actor="pytest",
                         account_snapshot={"game_account": "delivery-cancel-time"})
    buy, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=day, actor="pytest")
    fields = ({"delivery_direction": "BUY", "note": "买号换绑凭证", "bound_phone": "13700000001",
               "bound_phone_owner": "买号绑定人"} if action == "DELIVER" else
              {"amount": "20", "offset_event_id": buy.id, "pool_id": buy.pool_id, "reason": "退款"})
    event, _ = post_event(seeded_db, order.id, event_type=action, occurred_on=day, actor="pytest", **fields)
    seeded_db.commit()
    new_time = "2026-12-06T16:31:00"
    saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
        "id": event.id, "amount": str(event.amount), "expected_amount": str(event.amount),
        "expected": event_original(seeded_db, event.id, "occurred_at"), "occurred_at": new_time,
    }]})
    if action == "CANCEL":
        assert saved.status_code == 422 and "已冲销" in saved.json()["message"]
        new_time = "2026-12-01T16:31:00"
        saved = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{
            "id": event.id, "amount": str(event.amount), "expected_amount": str(event.amount),
            "expected": event_original(seeded_db, event.id, "occurred_at"), "occurred_at": new_time,
        }]})
    assert saved.status_code == 200, saved.text
    listed = seeded_client.get(f"/api/orders/{order.id}/ledger-row", headers=headers).json()
    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers).json()["detail_view"]
    assert {"last_event_type", "last_event_amount", "last_event_on"}.isdisjoint(listed)
    assert next(row["occurred_at"] for row in detail["execution_rows"] if row["event_id"] == event.id) == new_time
    if action == "CANCEL":
        assert next(row["occurred_at"] for row in detail["finance_rows"] if row["event_id"] == event.id) == new_time


def test_pickup_time_shown_in_inventory_and_execution_after_edit(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="pickup-time-check", business_mode="DISTRIBUTION",
                             inventory_type="PICKUP", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="TH", trade_date=date(2026, 11, 6),
                         actor="pytest", account_id=account.id)
    event, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="11520.00",
                          occurred_on=date(2026, 11, 6), actor="pytest")
    event.posted_at = datetime(2026, 11, 6, 16, 31)
    account.inventory_entry_at = datetime(2026, 12, 1, 0, 31)
    order_id, order_no, event_id = order.id, order.order_no, event.id
    seeded_db.commit()

    def shown_times():
        ledger = seeded_client.get("/api/stocks/inventory/ledger", params={"keyword": order_no}, headers=headers)
        assert ledger.status_code == 200, ledger.text
        stock, = ledger.json()["items"]
        assert stock["order"]["id"] == order_id
        detail = seeded_client.get(f"/api/orders/{order_id}/execution-detail", headers=headers)
        assert detail.status_code == 200, detail.text
        inbound, = [row for row in detail.json()["detail_view"]["execution_rows"] if row["category"] == "INBOUND"]
        assert inbound["event_id"] == event_id and inbound["action"] == "提号入库"
        return stock["account"]["inventory_entry_at"], inbound["occurred_at"]

    stock_time, action_time = shown_times()
    assert (stock_time, action_time) == ("2026-12-01T00:31:00", "2026-11-06T16:31:00")
    new_time = "2026-12-06T16:31:00"
    saved = seeded_client.patch(f"/api/orders/{order_id}/execution-edit", headers=headers, json={"events": [{
        "id": event_id, "amount": "11520.00", "expected_amount": "11520.00",
        "expected": {"occurred_at": action_time}, "occurred_at": new_time,
    }]})
    assert saved.status_code == 200, saved.text
    assert shown_times() == (new_time, new_time)


@pytest.mark.parametrize("original_day,new_day", [(1, 4), (4, 1)])
@pytest.mark.parametrize("order_type,business_mode,inventory_type", [("HS", "SELF", "RECOVERY"), ("TH", "DISTRIBUTION", "PICKUP")])
def test_event_date_can_move_across_reconciliation_without_rewriting_snapshot(seeded_client, seeded_db, headers, original_day, new_day, order_type, business_mode, inventory_type):
    from app.finance.reconciliation.create import create_reconciliation

    account = create_account(seeded_db, game_account=f"edit-date-reconciliation-{order_type}-{original_day}", business_mode=business_mode, inventory_type=inventory_type, actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    action, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, original_day), actor="pytest")
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.source_type == "ORDER_EVENT", Cashflow.source_id == action.event_no))
    recon = create_reconciliation(seeded_db, pool_id=flow.pool_id, reconciled_on=date(2026, 10, 3),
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


def test_operator_selection_rejects_unknown_users(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="unknown-operator", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order.id))
    response = seeded_client.patch(f"/api/orders/{order.id}/execution-edit", headers=headers, json={"events": [{"id": event.id, "expected_amount": "100", "amount": "100", "operator_user_ids": [999999], "expected": event_original(seeded_db, event.id, 'operator_user_ids')}]})
    assert response.status_code == 422
    seeded_db.expire_all()
    assert seeded_db.get(OrderEvent, event.id).operator_user_ids == [1]


def test_order_detail_edit_can_clear_order_note_and_business_operators(seeded_client, seeded_db, headers):
    """同时清空备注和必填入库操作人时拒绝整次修改。"""
    account = create_account(seeded_db, game_account="clear-order-fields", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.note = "旧备注"
    seeded_db.commit()

    response = seeded_client.patch(
        f"/api/orders/{order.id}/execution-edit",
        headers=headers,
        json={"events": [], "orders": [{"order_id": order.id, "form_extra": {"business_responsible_ids": []}, "note": None,
              "expected": {"form_extra": {"business_responsible_ids": (order.form_extra or {}).get("business_responsible_ids")}, "note": "旧备注"}}]},
    )

    assert response.status_code == 422, response.text
    seeded_db.rollback()
    seeded_db.expire_all()
    edited = seeded_db.get(Order, order.id)
    assert edited.created_by == "pytest"
    assert edited.form_extra["business_responsible_ids"] == [1]
    assert edited.note == "旧备注"


def test_order_detail_edit_updates_inventory_operator_ids(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="inventory-operator-ids", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type=order_type, trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    order.form_extra = {"business_responsible_ids": [1], "delivery_responsible_ids": [2]}
    seeded_db.flush()
    if has_buy_event:
        event, _ = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("100"), occurred_on=date(2026, 10, 1), actor="pytest", operator_user_ids=[2])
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    seeded_db.commit()

    detail = seeded_client.get(f"/api/orders/{order.id}/execution-detail", headers=headers)

    assert detail.status_code == 200
    assert detail.json()["orders"][0]["operator"] == "种子用户1"


def test_order_note_edit_rejects_stale_original(seeded_client, seeded_db, headers):
    account = create_account(seeded_db, game_account="stale-order-note", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id, note="原备注")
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
    order = create_order(seeded_db, form_extra={"business_responsible_ids": [1]}, order_type="HS", trade_date=date(2026, 10, 1), actor="pytest", account_id=account.id)
    event, flow = post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount="100", occurred_on=date(2026, 10, 1), actor="pytest", note="原备注")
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
