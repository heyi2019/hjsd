"""PROFIT-01 分润两种录入口径的契约测试。

口径（2026-10-26 用户裁决「不止可以填比例，也可以填金额，两个都选填」）：

- **按人模式**（items 不带 allocation_type）：每行一个姓名（user_id，空=公司归属），
  比例与金额都选填、同一行只能填一个。
  - 2026 年 10 月及之后的订单：公司占固定比例，未分配部分归最后一名人员。
- **按动作模式**（items 都带 allocation_type）：买号、售出、运营和公司四项。
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.core.errors import Validation
from app.domain.enums import AuditAction
from app.domain.foundation import AuditLog
from app.domain.trade_models.installment import Installment
from app.domain.trade_models.order import Order, OrderEvent
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations
from app.business.profit_allocation.view import get_allocations_view
from app.business.profit_allocation.terms import convert_action_allocation
from app.operations.reports.commission import commission_reconciliation

D = date(2026, 10, 17)


def test_rule_types_use_dictionary_codes(seeded_client, headers):
    response = seeded_client.get("/api/profit-allocation/rules", headers=headers)
    assert response.status_code == 200, response.text
    assert [row["rule_type"] for row in response.json()] == [
        "profit_allocation_rule_01", "profit_allocation_rule_02",
    ]


def test_allocation_view_calculates_remainder_once(seeded_db, monkeypatch):
    from app.business.profit_allocation import calculation

    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
    ])
    calls = []
    original = calculation._preserved_remainder
    def counted(*args, **kwargs):
        calls.append(1)
        return original(*args, **kwargs)
    monkeypatch.setattr(calculation, "_preserved_remainder", counted)
    view = get_allocations_view(seeded_db, order_id)
    assert view["needs_adjustment"] is False
    assert len(calls) == 1


def test_allocation_view_reads_stored_allocations_once(seeded_db):
    from sqlalchemy import event

    order_id = _order_with_profit(seeded_db)
    statements = []
    engine = seeded_db.get_bind()

    def capture(_conn, _cursor, statement, _parameters, _context, _executemany):
        if "from order_profit_allocations" in statement.lower():
            statements.append(statement)

    event.listen(engine, "before_cursor_execute", capture)
    try:
        view = get_allocations_view(seeded_db, order_id)
    finally:
        event.remove(engine, "before_cursor_execute", capture)
    assert view["order_profit"] == Decimal("500.00")
    assert len(statements) == 1


def _order_with_profit(seeded_db, *, buy: str = "1000", sell: str = "1500", sale_date: date = D) -> int:
    """造一单有已过账 BUY/SELL 的订单，利润 = sell - buy。"""
    account = create_account(
        seeded_db,
        game_account=f"alloc-{buy}-{sell}",
        business_mode="SELF",
        inventory_type="RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="HS",
        owner_id=1,
        trade_date=D,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(buy),
        occurred_on=D, actor="pytest", pool_id=1,
    )
    post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal(sell),
        occurred_on=sale_date, actor="pytest", pool_id=1,
    )
    return order.id


@pytest.mark.parametrize(
    ("status", "allowed"),
    [("PENDING", False), ("ACTIVE", False), ("OVERDUE", False), ("DEFAULTED", False),
     ("SETTLED", True), ("DELIVERED", True), ("CLOSED", True)],
)
def test_installment_profit_allocation_requires_finished_contract(seeded_client, seeded_db, headers, status, allowed):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.status = "INSTALLMENT"
    seeded_db.add(Installment(
        order_id=order_id, inst_no=f"{order.order_no}-FQ", contract_type="STOCK_SALE",
        principal=Decimal("100"), down_payment=Decimal("0"), periods=1, per_period=Decimal("100"),
        first_due_on=D, status=status, created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()
    ledger = seeded_client.get("/api/orders", params={"keyword": order.order_no}, headers=headers)
    assert ledger.status_code == 200, ledger.text
    assert ledger.json()["items"][0]["profit_allocation_allowed"] is allowed
    response = seeded_client.put(f"/api/orders/{order_id}/profit-allocations", headers=headers, json={
        "items": [{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    })
    assert response.status_code == (200 if allowed else 422), response.text
    if not allowed:
        assert "分期结束后才能配置分润" in response.text
        assert seeded_db.scalar(select(OrderProfitAllocation.id).where(OrderProfitAllocation.order_id == order_id)) is None


@pytest.mark.parametrize(
    ("buy", "sell", "field", "buy_share", "sell_share", "expected_last", "expected_company"),
    [
        ("1000", "1500", "allocation_rate", "10", "20", "150.00", "200.00"),
        ("1000", "1500", "allocation_amount", "50", "100", "150.00", "200.00"),
        ("1500", "1000", "allocation_rate", "10", "20", "-100.00", "-250.00"),
        ("1500", "1000", "allocation_amount", "-50", "-100", "-100.00", "-250.00"),
    ],
)
def test_grouped_remainder_goes_to_last_selected_person(
    seeded_db, buy, sell, field, buy_share, sell_share, expected_last, expected_company,
):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", field: buy_share},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", field: sell_share},
        {"allocation_type": "OPERATION", "employee_ids": [1, 2], "role": "SERVICE", field: "0"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    rows = {(row["allocation_type"], row["user_id"]): Decimal(row["allocation_amount"]) for row in view["items"]}
    assert rows[("OPERATION", 1)] == Decimal("0.00")
    assert rows[("OPERATION", 2)] == Decimal(expected_last)
    assert rows[("COMPANY", None)] == Decimal(expected_company)
    assert sum(rows.values()) == Decimal(sell) - Decimal(buy)


def test_allocation_reads_pending_and_allocated_notification_positions_together(seeded_db):
    from sqlalchemy import event

    order_id = _order_with_profit(seeded_db)
    statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        if "from notifications" in statement.lower() and "max(" in statement.lower():
            statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
        ])
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert len(statements) == 1


def test_person_allocation_locks_order_before_reading_profit(seeded_db):
    from sqlalchemy import event

    order_id = _order_with_profit(seeded_db)
    statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
        ])
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    locked = [index for index, statement in enumerate(statements)
              if "FOR UPDATE" in statement.upper() and "orders" in statement.lower()]
    profit_reads = [index for index, statement in enumerate(statements)
                    if "cashflow" in statement.lower() and statement.lstrip().upper().startswith("SELECT")]
    assert locked and profit_reads and locked[0] < profit_reads[0]


def test_person_remainder_keeps_company_share_and_totals_one_hundred(seeded_db):
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    rows = {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]}
    assert rows == {1: Decimal("50.00"), 2: Decimal("250.00"), None: Decimal("200.00")}


def test_company_only_allocation_requires_full_company_rate():
    from app.business.profit_allocation.calculation import calculate_distribution
    company = OrderProfitAllocation(id=1, order_id=1, user_id=None, role="OWNER", allocation_type="COMPANY", allocation_rate=100, allocation_amount=0)
    rows = [company]
    _, amounts, rates, needs_adjustment = calculate_distribution(rows, Decimal("100"), Decimal("100"))
    assert needs_adjustment is False
    assert amounts == {1: Decimal("100.00")} and rates == {1: Decimal("100.00")}
    assert calculate_distribution(rows, Decimal("100"), Decimal("40"))[3] is True


def test_allocation_candidates_reuses_loaded_events(seeded_db):
    from sqlalchemy import event
    from app.business.profit_allocation.candidates import allocation_candidates

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {}
    for item in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)):
        if item.event_type in {"BUY", "SELL"}:
            item.operator_user_ids = [1]
    seeded_db.add(OrderEvent(order_id=order_id, event_no="OLDER-DATE-NEWER-BUY", event_type="BUY", amount=0,
                             occurred_on=date(2026, 1, 1), is_posted=True, operator_user_ids=[2],
                             created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        if "from order_events" in statement.lower():
            statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        candidates = allocation_candidates(seeded_db, order)
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert candidates["BUY"] == [2] and candidates["SELL"] == [1]
    assert len(statements) == 1


def test_fallback_action_actors_use_latest_posted_events_in_one_query(seeded_db):
    from sqlalchemy import event
    from app.business.profit_allocation.candidates import resolve_action_actor_ids
    from app.domain.users import User

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {}
    for item in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)):
        if item.event_type in {"BUY", "SELL"}:
            item.operator_user_ids = [1 if item.event_type == "BUY" else 2]
    seeded_db.add_all([
        OrderEvent(order_id=order_id, event_no="LATEST-BUY", event_type="BUY", amount=0, occurred_on=D,
                   is_posted=True, operator_user_ids=[2], created_by="pytest", updated_by="pytest"),
        OrderEvent(order_id=order_id, event_no="UNPOSTED-BUY", event_type="BUY", amount=0, occurred_on=D,
                   is_posted=False, operator_user_ids=[1], created_by="pytest", updated_by="pytest"),
    ])
    seeded_db.get(User, 2).is_active = False
    seeded_db.flush()
    statements = []
    user_statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        if "from order_events" in statement.lower():
            statements.append(statement)
        if "from users" in statement.lower():
            user_statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert resolve_action_actor_ids(seeded_db, order) == {"BUY": [2], "SELL": [2]}
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert len(statements) == 1
    assert len(user_statements) == 1


def test_configured_action_actors_are_loaded_in_one_user_query(seeded_db):
    from sqlalchemy import event
    from app.business.profit_allocation.candidates import resolve_action_actor_ids

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {**(order.form_extra or {}), "business_responsible_ids": [1], "sell_delivery_responsible_ids": [2]}
    seeded_db.flush()
    statements = []
    connection = seeded_db.connection()
    def capture(_connection, _cursor, statement, _parameters, _context, _executemany):
        if "from users" in statement.lower():
            statements.append(statement)
    event.listen(connection, "before_cursor_execute", capture)
    try:
        assert resolve_action_actor_ids(seeded_db, order) == {"BUY": [1], "SELL": [2]}
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert len(statements) == 1
    from app.domain.users import User
    seeded_db.get(User, 1).is_active = False
    seeded_db.flush()
    with pytest.raises(Validation, match="BUY 动作操作人不存在或已停用"):
        resolve_action_actor_ids(seeded_db, order)
    assert resolve_action_actor_ids(seeded_db, order, strict=False) == {"BUY": [], "SELL": [2]}


def test_displayed_seller_candidate_matches_save_validation_when_operator_missing(seeded_db):
    from app.business.profit_allocation.candidates import allocation_candidates, resolve_action_actor_ids
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    event = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL"))
    event.operator_user_ids = []
    event.created_by = "seeduser2"
    seeded_db.flush()
    assert allocation_candidates(seeded_db, order)["SELL"] == resolve_action_actor_ids(seeded_db, order)["SELL"] == [2]
    event.created_by = "missing-actor"
    seeded_db.flush()
    assert allocation_candidates(seeded_db, order)["SELL"] == []
    with pytest.raises(Validation, match="动作执行人不存在"):
        resolve_action_actor_ids(seeded_db, order)


def test_legacy_company_only_partial_rate_is_excluded_from_confirmed_total(seeded_db):
    order_id = _order_with_profit(seeded_db)
    seeded_db.add(OrderProfitAllocation(order_id=order_id, user_id=None, role="OWNER", allocation_type="COMPANY", allocation_rate=40))
    seeded_db.flush()
    report = commission_reconciliation(seeded_db, order_id=order_id)
    assert report["order_groups"][0]["needs_adjustment"] is True
    assert report["order_groups"][0]["profit_base"] is None
    assert report["total"]["profit_base"] == Decimal("0.00")


def test_legacy_missing_company_rate_is_unconfigured_in_commission(seeded_db, seeded_client, headers):
    order_id = _order_with_profit(seeded_db, sale_date=date(2026, 9, 30))
    seeded_db.add(OrderProfitAllocation(order_id=order_id, user_id=1, role="OWNER", allocation_rate=Decimal("20")))
    seeded_db.flush()
    response = seeded_client.get("/api/reports/commission", params={"all_people": "true"}, headers=headers)
    assert response.status_code == 200, response.text
    group = next(row for row in response.json()["order_groups"] if row["order_id"] == order_id)
    assert group["allocation_unconfigured"] is True
    assert group["profit_base"] is None
    assert Decimal(response.json()["total"]["profit_base"]) == Decimal("0")
    from app.core.security import CurrentUser
    from app.operations.reports.commission import personal_commission_total
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    assert personal_commission_total(seeded_db, user=user) is None
    export = seeded_client.get("/api/reports/commission/export.csv", params={"all_people": "true"}, headers=headers)
    assert export.status_code == 200 and "未配置" in export.text
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": None, "role": "OWNER", "allocation_rate": "0"},
    ])
    updated = commission_reconciliation(seeded_db, order_id=order_id)
    assert updated["order_groups"][0]["allocation_unconfigured"] is False
    assert updated["total"]["profit_base"] == Decimal("500.00")
    assert personal_commission_total(seeded_db, user=user) == Decimal("500.00")


@pytest.mark.parametrize(("buy", "sell", "first", "last", "company"), [
    ("1000", "1500", "50.00", "250.00", "200.00"),
    ("1500", "1000", "-50.00", "-250.00", "-200.00"),
])
def test_rule_one_completes_remainder_with_per_order_company_rate(seeded_db, buy, sell, first, last, company):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell, sale_date=date(2026, 9, 30))
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "0"},
        {"user_id": None, "role": "OWNER", "allocation_rate": "40"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    rows = {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]}
    assert rows == {1: Decimal(first), 2: Decimal(last), None: Decimal(company)}
    assert view["company_rate_editable"] is True


@pytest.mark.parametrize(("field", "value"), [("allocation_rate", "10"), ("allocation_amount", "50")])
def test_rule_one_grouped_form_uses_selected_remainder_recipient(seeded_client, seeded_db, headers, field, value):
    order_id = _order_with_profit(seeded_db, sale_date=date(2026, 9, 30))
    items = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", field: value},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", field: "0"},
        {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", field: "0"},
        {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_rate": "40"},
    ]
    response = seeded_client.put(f"/api/orders/{order_id}/profit-allocations", headers=headers, json={
        "items": items, "amounts_changed": field == "allocation_amount", "rates_changed": field == "allocation_rate",
        "expected_order_profit": "500.00", "remainder_recipient": {"allocation_type": "SELL", "user_id": 1},
    })
    assert response.status_code == 200, response.text
    view = response.json()
    amounts = {(row["allocation_type"], row["user_id"]): Decimal(row["allocation_amount"]) for row in view["items"]}
    assert amounts == {("BUY", 1): Decimal("50"), ("SELL", 1): Decimal("250"),
                       ("OPERATION", 2): Decimal("0"), ("COMPANY", None): Decimal("200")}
    assert view["remainder_recipient"] == {"allocation_type": "SELL", "user_id": 1}


def test_overallocated_after_profit_change_requires_manual_adjustment(seeded_db, seeded_client, headers):
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "55"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "5"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                    amount="1000", actor="pytest", order_id=order_id)
    view = get_allocations_view(seeded_db, order_id)
    assert view["needs_adjustment"] is True
    stored = seeded_db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order_id).order_by(OrderProfitAllocation.id)).all()
    assert stored[0].allocation_rate == Decimal("55")
    report = commission_reconciliation(seeded_db, order_id=order_id)
    assert report["order_groups"][0]["needs_adjustment"] is True
    assert report["total"]["profit_base"] == Decimal("0")
    api = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers)
    assert api.status_code == 200 and api.json()["needs_adjustment"] is True
    report_api = seeded_client.get("/api/reports/commission", headers=headers, params={"all_people": "true"})
    assert report_api.status_code == 200
    assert report_api.json()["order_groups"][0]["needs_adjustment"] is True
    assert report_api.json()["order_groups"][0]["profit_base"] is None
    export = seeded_client.get("/api/reports/commission/export.csv", headers=headers, params={"all_people": "true"})
    assert export.status_code == 200 and "待调整" in export.text
    scopes = seeded_client.get("/api/list-columns", headers=headers).json()
    columns = next(scope["columns"] for scope in scopes if scope["code"] == "RPT_COMMISSION")
    config = seeded_client.put("/api/list-columns/RPT_COMMISSION", headers=headers, json={"items": [
        {"column_key": column["key"], "is_visible": False if column["key"] == "profit_base" else column["is_visible"], "sort_order": index}
        for index, column in enumerate(columns)
    ]})
    assert config.status_code == 200, config.text
    export = seeded_client.get("/api/reports/commission/export.csv", headers=headers, params={"all_people": "true"})
    assert export.status_code == 200 and "分润状态" in export.text and "待调整" in export.text
    from app.core.security import CurrentUser
    from app.operations.reports.commission import personal_commission_total
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"], owner_scope="ALL")
    assert personal_commission_total(seeded_db, user=user) is None
    summary = seeded_client.get("/api/workbench/summary", headers=headers, params={"from": D.isoformat(), "to": D.isoformat()})
    assert summary.status_code == 200 and summary.json()["personal_earnings_pending"] is True
    assert summary.json()["personal_earnings"] is None
    from app.domain.notifications import Notification
    notification_id = seeded_db.scalar(select(Notification.id).where(Notification.entity_id == seeded_db.get(Order, order_id).order_no,
                                                                     Notification.notification_type == "PROFIT_ALLOCATED",
                                                                     Notification.recipient_user_id == 1))
    details = seeded_client.get("/api/notifications/profit-details", headers=headers, params={"ids": notification_id})
    assert details.status_code == 200 and details.json()[0]["needs_adjustment"] is True
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "40"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "10"},
    ])
    assert get_allocations_view(seeded_db, order_id)["needs_adjustment"] is False
    report = commission_reconciliation(seeded_db, order_id=order_id)
    assert report["order_groups"][0]["needs_adjustment"] is False
    assert report["total"]["profit_base"] == Decimal("-500")


def test_fixed_amounts_over_new_personnel_pool_require_adjustment(seeded_db):
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "150"},
        {"user_id": 2, "role": "OWNER", "allocation_amount": "150"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER", amount="300", actor="pytest", order_id=order_id)
    view = get_allocations_view(seeded_db, order_id)
    assert view["needs_adjustment"] is True
    report = commission_reconciliation(seeded_db, order_id=order_id)
    assert report["order_groups"][0]["profit_base"] is None


def test_small_fixed_amount_that_fits_rounded_pool_is_not_pending(seeded_db):
    order_id = _order_with_profit(seeded_db, buy="100", sell="100.03")
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "0.02"},
        {"user_id": 2, "role": "OWNER", "allocation_amount": "0"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    assert view["needs_adjustment"] is False
    assert {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]} == {
        1: Decimal("0.02"), 2: Decimal("0.00"), None: Decimal("0.01"),
    }
    from app.business.profit_allocation.calculation import calculate_distribution
    stored = list(seeded_db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order_id)).all())
    _, _, rates, _ = calculate_distribution(stored, Decimal("0.03"), Decimal("40"))
    assert sum(rates.values()) == Decimal("100") and min(rates.values()) >= 0


def test_pending_action_allocation_can_be_fixed_through_form_api(seeded_db, seeded_client, headers):
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "55"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "5"},
        {"allocation_type": "OPERATION", "employee_ids": [], "role": "SERVICE", "allocation_rate": "0"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER", amount="1000", actor="pytest", order_id=order_id)
    view = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers).json()
    assert view["needs_adjustment"] is True
    rows = view["form_rows"]
    next(row for row in rows if row["allocation_type"] == "BUY")["allocation_rate"] = "40"
    rows = [{**row, "allocation_rate": row["allocation_rate"] or None,
             "allocation_amount": row["allocation_amount"] or None} for row in rows]
    response = seeded_client.put(f"/api/orders/{order_id}/profit-allocations", headers=headers, json={
        "items": rows, "amounts_changed": False, "rates_changed": True, "expected_order_profit": "-500.00",
        "remainder_recipient": {"allocation_type": "SELL", "user_id": 1},
    })
    assert response.status_code == 200, response.text
    assert response.json()["needs_adjustment"] is False
    assert commission_reconciliation(seeded_db, order_id=order_id)["total"]["profit_base"] == Decimal("-500")


def test_remainder_preserves_earlier_rates_when_profit_turns_into_loss(seeded_db):
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                    amount="1000", actor="pytest", order_id=order_id)
    view = get_allocations_view(seeded_db, order_id)
    amounts = {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]}
    assert amounts == {1: Decimal("-50.00"), 2: Decimal("-200.00"), None: Decimal("-250.00")}
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order_id)
    assert {row["user_id"]: row["profit_base"] for row in group["orders"]} == amounts


def test_remainder_preserves_earlier_amounts_when_profit_decreases(seeded_db):
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "50"},
        {"user_id": 2, "role": "OWNER", "allocation_amount": "100"},
        {"user_id": 3, "role": "OWNER", "allocation_amount": "0"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                    amount="100", actor="pytest", order_id=order_id)
    view = get_allocations_view(seeded_db, order_id)
    amounts = {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]}
    assert amounts == {1: Decimal("50.00"), 2: Decimal("100.00"), 3: Decimal("90.00"), None: Decimal("160.00")}


def test_remainder_follows_last_configured_person_across_action_groups(seeded_client, seeded_db, headers):
    order_id = _order_with_profit(seeded_db)
    url = f"/api/orders/{order_id}/profit-allocations"
    rows = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "10"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "20"},
        {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_rate": "0"},
        {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_rate": "40"},
    ]
    payload = {"items": rows, "amounts_changed": False, "rates_changed": True,
               "remainder_recipient": {"allocation_type": "BUY", "user_id": 1}}
    response = seeded_client.put(url, headers=headers, json=payload)
    assert response.status_code == 200, response.text
    data = response.json()
    amounts = {(item["allocation_type"], item["user_id"]): Decimal(item["allocation_amount"]) for item in data["items"]}
    assert amounts[("BUY", 1)] == Decimal("200.00")
    assert amounts[("SELL", 1)] == Decimal("100.00")
    assert amounts[("OPERATION", 2)] == Decimal("0.00")
    assert amounts[("COMPANY", None)] == Decimal("200.00")
    assert data["remainder_recipient"] == payload["remainder_recipient"]
    assert seeded_client.get(url, headers=headers).json()["remainder_recipient"] == payload["remainder_recipient"]
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order_id)
    assert next(item["profit_base"] for item in group["orders"] if item["allocation_type"] == "BUY") == Decimal("200.00")

    payload["remainder_recipient"] = {"allocation_type": "BUY", "user_id": 8}
    invalid = seeded_client.put(url, headers=headers, json=payload)
    assert invalid.status_code == 422


def test_rule_effective_periods_cannot_overlap_and_preserve_sale_time_rates(seeded_client, seeded_db, headers):
    url = "/api/profit-allocation/rules"
    initial = seeded_client.get(url, headers=headers)
    assert initial.status_code == 200, initial.text
    rules = initial.json()
    rule2 = next(rule for rule in rules if rule["rule_type"] == "profit_allocation_rule_02")
    assert rule2["starts_on"] == "2026-10-01"
    assert rule2["profit_rate"] == "40.00"
    assert rule2["loss_rate"] == "50.00"

    overlap = seeded_client.post(url, headers=headers, json={
        "rule_type": "profit_allocation_rule_01", "starts_on": "2026-12-01", "ends_on": "2027-01-01",
    })
    assert overlap.status_code == 422
    closed = seeded_client.put(f"{url}/{rule2['id']}", headers=headers, json={
        "rule_type": "profit_allocation_rule_02", "starts_on": "2026-10-01", "ends_on": "2026-12-31",
        "profit_rate": "40", "loss_rate": "50",
    })
    assert closed.status_code == 200, closed.text
    new_rule = seeded_client.post(url, headers=headers, json={
        "rule_type": "profit_allocation_rule_02", "starts_on": "2027-01-01", "ends_on": None,
        "profit_rate": "25", "loss_rate": "50",
    })
    assert new_rule.status_code == 201, new_rule.text

    october_order = _order_with_profit(seeded_db)
    january_order = _order_with_profit(seeded_db, buy="1100", sell="1600", sale_date=date(2027, 1, 1))
    october = seeded_client.get(f"/api/orders/{october_order}/profit-allocations", headers=headers).json()
    january = seeded_client.get(f"/api/orders/{january_order}/profit-allocations", headers=headers).json()
    assert october["company_rate"] == "40.00"
    assert january["company_rate"] == "25.00"


def test_sale_without_matching_rule_can_be_configured_later(seeded_client, seeded_db, headers):
    url = "/api/profit-allocation/rules"
    rule2 = next(rule for rule in seeded_client.get(url, headers=headers).json() if rule["rule_type"] == "profit_allocation_rule_02")
    closed = seeded_client.put(f"{url}/{rule2['id']}", headers=headers, json={
        "rule_type": "profit_allocation_rule_02", "starts_on": "2026-10-01", "ends_on": "2026-10-31",
        "profit_rate": "40", "loss_rate": "50",
    })
    assert closed.status_code == 200, closed.text
    order_id = _order_with_profit(seeded_db, sale_date=date(2026, 11, 2))
    assert seeded_db.get(Order, order_id).profit_rule_id is None
    allocation_url = f"/api/orders/{order_id}/profit-allocations"
    unconfigured = seeded_client.get(allocation_url, headers=headers).json()
    assert unconfigured["profit_rule"] is None and unconfigured["rule_configured"] is False
    assert unconfigured["company_rate"] is None and unconfigured["allocatable_profit"] is None
    detail = seeded_client.get(f"/api/orders/{order_id}", headers=headers).json()
    assert detail["profit_rule"] is None
    items = [{"user_id": 1, "role": "OWNER", "allocation_rate": "10"}]
    assert seeded_client.put(allocation_url, headers=headers, json={"items": items}).status_code == 422
    added = seeded_client.post(url, headers=headers, json={
        "rule_type": "profit_allocation_rule_02", "starts_on": "2026-11-01", "ends_on": None,
        "profit_rate": "25", "loss_rate": "50",
    })
    assert added.status_code == 201, added.text
    seeded_db.refresh(seeded_db.get(Order, order_id))
    assert seeded_db.get(Order, order_id).profit_rule_id == added.json()["id"]
    configured = seeded_client.get(allocation_url, headers=headers).json()
    assert configured["profit_rule"] == "profit_allocation_rule_02" and configured["company_rate"] == "25.00"
    assert seeded_client.get(f"/api/orders/{order_id}", headers=headers).json()["profit_rule"] == "profit_allocation_rule_02"
    ledger = seeded_client.get("/api/orders", params={"keyword": seeded_db.get(Order, order_id).order_no}, headers=headers).json()
    assert ledger["items"][0]["profit_rule"] == "profit_allocation_rule_02"
    saved = seeded_client.put(allocation_url, headers=headers, json={"items": items})
    assert saved.status_code == 200, saved.text
    assert seeded_db.get(Order, order_id).profit_rule_id == added.json()["id"]


@pytest.mark.parametrize(("field", "buy_share", "sell_share", "operation"), [
    ("allocation_rate", "10", "20", {"allocation_rate": "0"}),
    ("allocation_rate", "10", "20", {}),
    ("allocation_amount", "50", "100", {}),
])
def test_grouped_remainder_does_not_require_an_unselected_operation_person(
    seeded_db, field, buy_share, sell_share, operation,
):
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", field: buy_share},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", field: sell_share},
        {"allocation_type": "OPERATION", "employee_ids": [], "role": "SERVICE", **operation},
    ])
    view = get_allocations_view(seeded_db, order_id)
    rows = {(row["allocation_type"], row["user_id"]): Decimal(row["allocation_amount"]) for row in view["items"]}
    assert rows[("BUY", 1)] == Decimal("50.00")
    assert rows[("SELL", 1)] == Decimal("250.00")
    assert rows[("COMPANY", None)] == Decimal("200.00")
    assert sum(rows.values()) == Decimal("500.00")
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order_id)
    assert not any(row["allocation_type"] == "OPERATION" for row in group["orders"])


@pytest.mark.parametrize(("trade_date", "sale_date", "last_amount"), [
    (date(2026, 10, 1), date(2026, 9, 30), "0.00"),
    (date(2026, 9, 30), date(2026, 10, 1), "150.00"),
])
def test_existing_partial_allocations_use_sale_date_for_remainder(seeded_db, trade_date, sale_date, last_amount):
    order_id = _order_with_profit(seeded_db, sale_date=sale_date)
    seeded_db.get(Order, order_id).trade_date = trade_date
    rows = [
        OrderProfitAllocation(order_id=order_id, user_id=1, role="BUYER", allocation_type="BUY", allocation_amount=50),
        OrderProfitAllocation(order_id=order_id, user_id=1, role="SALES", allocation_type="SELL", allocation_amount=100),
        OrderProfitAllocation(order_id=order_id, user_id=2, role="SERVICE", allocation_type="OPERATION", allocation_amount=0),
        OrderProfitAllocation(order_id=order_id, user_id=None, role="OWNER", allocation_type="COMPANY", allocation_amount=200),
    ]
    seeded_db.add_all(rows)
    seeded_db.flush()
    view = get_allocations_view(seeded_db, order_id)
    last = next(row for row in view["items"] if row["allocation_type"] == "OPERATION")
    assert Decimal(last["allocation_amount"]) == Decimal(last_amount)
    assert Decimal(rows[2].allocation_amount) == Decimal("0.00")


def test_zero_profit_remainder_still_allocates_one_hundred_percent(seeded_db):
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1000")
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "10"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "20"},
        {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_rate": "0"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    rates = {(row["allocation_type"], row["user_id"]): Decimal(row["allocation_rate"]) for row in view["items"]}
    assert rates[("COMPANY", None)] == Decimal("40.00")
    assert rates[("OPERATION", 2)] == Decimal("30.00")
    assert sum(rates.values()) == Decimal("100.00")


def test_small_profit_keeps_company_rate_and_grouped_rates_total_one_hundred(seeded_db):
    order_id = _order_with_profit(seeded_db, buy="100", sell="100.03")
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "10"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "20"},
        {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_rate": "0"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    totals = view["totals_by_type"]
    assert {kind: totals[kind]["allocation_rate"] for kind in totals} == {
        "BUY": Decimal("10.00"), "SELL": Decimal("20.00"),
        "OPERATION": Decimal("30.00"), "COMPANY": Decimal("40.00"),
    }
    assert sum(item["allocation_amount"] for item in totals.values()) == Decimal("0.03")


@pytest.mark.parametrize(("buy", "sell", "company_rate", "expected_company"), [
    ("1000", "1500", "25", "125.00"),
    ("1500", "1000", "70", "-350.00"),
])
def test_rule_one_company_rate_is_configured_per_order(seeded_db, buy, sell, company_rate, expected_company):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell, sale_date=date(2026, 9, 30))
    staff_rate = str(Decimal("100") - Decimal(company_rate))
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": staff_rate},
        {"user_id": None, "role": "OWNER", "allocation_rate": company_rate},
    ])
    view = get_allocations_view(seeded_db, order_id)
    company = next(row for row in view["items"] if row["user_id"] is None)
    assert view["company_rate"] == Decimal(company_rate)
    assert Decimal(company["allocation_amount"]) == Decimal(expected_company)
    assert sum(Decimal(row["allocation_amount"]) for row in view["items"]) == Decimal(sell) - Decimal(buy)
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order_id)
    assert next(row["profit_base"] for row in group["orders"] if row["user_id"] is None) == Decimal(expected_company)


@pytest.mark.parametrize(("buy", "sell"), [("1000", "1500"), ("1500", "1000")])
def test_rule_one_can_allocate_one_hundred_percent_to_company(seeded_db, buy, sell):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell, sale_date=date(2026, 9, 30))
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "0"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "0"},
        {"allocation_type": "OPERATION", "employee_ids": [], "role": "SERVICE"},
        {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_rate": "100"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    company = next(row for row in view["items"] if row["allocation_type"] == "COMPANY")
    assert Decimal(company["allocation_amount"]) == Decimal(sell) - Decimal(buy)
    assert view["company_rate"] == Decimal("100")


def test_rule_one_company_rate_must_be_explicit_even_when_zero(seeded_client, seeded_db, headers):
    order_id = _order_with_profit(seeded_db, sale_date=date(2026, 9, 30))
    url = f"/api/orders/{order_id}/profit-allocations"
    employee = {"user_id": 1, "role": "OWNER", "allocation_rate": "100"}
    for company in ({"user_id": None, "role": "OWNER"},
                    {"user_id": None, "role": "OWNER", "allocation_rate": None}):
        response = seeded_client.put(url, headers=headers, json={"items": [employee, company]})
        assert response.status_code == 422, response.text
    response = seeded_client.put(url, headers=headers, json={"items": [employee, {
        "user_id": None, "role": "OWNER", "allocation_rate": "0",
    }]})
    assert response.status_code == 200, response.text
    assert response.json()["company_rate"] == "0.00"


def test_rule_one_missing_company_rate_is_unconfigured(seeded_client, seeded_db, headers):
    order_id = _order_with_profit(seeded_db, sale_date=date(2026, 9, 30))
    response = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["company_rate"] is None
    assert data["allocatable_profit"] is None
    assert next(row for row in data["form_rows"] if row["allocation_type"] == "COMPANY")["allocation_rate"] == ""

    # 有历史人员记录但没有公司比例时，保留历史人员记录，不虚构公司份额。
    seeded_db.add_all([
        OrderProfitAllocation(order_id=order_id, user_id=1, role="OWNER", allocation_rate=Decimal("10")),
        OrderProfitAllocation(order_id=order_id, user_id=2, role="OWNER", allocation_rate=Decimal("20")),
    ])
    seeded_db.flush()
    group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == order_id)
    assert group["allocation_unconfigured"] is True
    assert {row["user_id"]: row["profit_base"] for row in group["orders"]} == {1: None, 2: None}
    assert [row.allocation_rate for row in seeded_db.scalars(select(OrderProfitAllocation).where(
        OrderProfitAllocation.order_id == order_id).order_by(OrderProfitAllocation.id))] == [Decimal("10"), Decimal("20")]


def test_allocation_terms_use_profit_and_loss_company_rates(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    assert order is not None

    profit_view = get_allocations_view(seeded_db, order_id)
    profit_terms = {key: profit_view[key] for key in ("order_profit", "company_rate", "allocatable_profit")}
    assert profit_terms == {
        "order_profit": Decimal("500.00"),
        "company_rate": Decimal("40.00"),
        "allocatable_profit": Decimal("300.00"),
    }

    loss_order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")
    loss_order = seeded_db.get(Order, loss_order_id)
    assert loss_order is not None
    loss_terms = get_allocations_view(seeded_db, loss_order_id)
    assert loss_terms["company_rate"] == Decimal("50.00")
    assert loss_terms["allocatable_profit"] == Decimal("-250.00")


def test_convert_uses_total_profit_base_not_allocatable(seeded_db):
    """换算比例↔金额的基数必须是对账口径的总利润，不是扣公司后的可分配利润。

    回归锁：利润 500、公司 40%，BUY 20% 应为 100（总利润×20%），
    而不是 60（可分配利润 300×20%）。两者差额正是公司那 40% 份额。
    """
    order_id = _order_with_profit(seeded_db)  # 利润 500
    # 比例→金额：20% × 500 = 100（若误用可分配利润 300 会得到 60）
    assert convert_action_allocation(
        seeded_db, order_id, direction="RATE_TO_AMOUNT", value=Decimal("20")
    ) == Decimal("100.00")
    # 金额→比例：100 / 500 = 20%（若误用可分配利润 300 会得到 33.33）
    assert convert_action_allocation(
        seeded_db, order_id, direction="AMOUNT_TO_RATE", value=Decimal("100")
    ) == Decimal("20.00")


@pytest.mark.parametrize(("buy", "sell", "buy_share", "sell_share", "sell_rate"), [
    ("1000", "1500", "100", "200", "40.00"),
    ("1500", "1000", "-100", "-150", "30.00"),
])
def test_allocation_view_returns_grouped_rates_for_display(seeded_db, buy, sell, buy_share, sell_share, sell_rate):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell)
    seeded_db.get(Order, order_id).form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [1]}
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": buy_share},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": sell_share},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
    ])
    view = get_allocations_view(seeded_db, order_id)
    assert view["totals_by_type"]["BUY"]["allocation_amount"] == Decimal(buy_share)
    assert view["totals_by_type"]["BUY"]["allocation_rate"] == Decimal("20.00")
    assert view["totals_by_type"]["SELL"]["allocation_rate"] == Decimal(sell_rate)


def test_allocation_form_rows_preserve_totals_and_existing_people_when_no_candidates():
    from app.business.profit_allocation.listing import allocation_form_rows

    items = [
        {"allocation_type": "BUY", "user_id": 1, "role": "BUYER"},
        {"allocation_type": "BUY", "user_id": 2, "role": "BUYER"},
    ]
    totals = {"BUY": {"allocation_rate": Decimal("20.00"), "allocation_amount": Decimal("100.00")}}
    candidates = {"BUY": [3], "SELL": [], "OPERATION": [], "COMPANY": []}
    rows = allocation_form_rows(items, candidates, totals, Decimal("40.00"))
    assert rows[0] == {"allocation_type": "BUY", "employee_ids": [3], "role": "BUYER", "allocation_rate": "20.00", "allocation_amount": "100.00"}
    assert rows[-1]["allocation_rate"] == "40.00"
    candidates["BUY"] = []
    assert allocation_form_rows(items, candidates, totals, Decimal("40.00"))[0]["employee_ids"] == [1, 2]


def test_allocation_candidates_follow_order_responsibles_and_events(seeded_db, seeded_client, headers):
    from app.core.security import CurrentUser
    from app.domain.trade_models.order import OrderEvent

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    buy = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "BUY"))
    sell = seeded_db.scalar(select(OrderEvent).where(OrderEvent.order_id == order_id, OrderEvent.event_type == "SELL"))
    buy.operator_user_ids = [2, 2]
    sell.operator_user_ids = [2]
    order.form_extra = {"business_responsible_ids": [1, 1], "sell_delivery_responsible_ids": [1]}
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    candidates = get_allocations_view(seeded_db, order_id, user=user)["action_candidates"]
    assert candidates == {"BUY": [1], "SELL": [1], "OPERATION": [1], "COMPANY": []}
    response = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["action_candidates"] == candidates
    order.form_extra = {}
    candidates = get_allocations_view(seeded_db, order_id, user=user)["action_candidates"]
    assert candidates == {"BUY": [2], "SELL": [2], "OPERATION": [], "COMPANY": []}
    sell.operator_user_ids = []
    seeded_db.flush()
    # 没有操作人时，候选应与保存校验一样回退到事件创建人。
    from app.business.profit_allocation.candidates import resolve_action_actor_ids
    assert get_allocations_view(seeded_db, order_id, user=user)["action_candidates"]["SELL"] == resolve_action_actor_ids(seeded_db, order)["SELL"]


def test_grouped_allocation_derives_responsible_ids_on_server(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "100"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "200"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
    ], form_extra={"business_responsible_ids": [999], "sell_delivery_responsible_ids": [999]})
    assert order.form_extra["business_responsible_ids"] == [1]
    assert order.form_extra["sell_delivery_responsible_ids"] == [1]
    assert order.form_extra["operation_responsible_ids"] == [1]


@pytest.mark.parametrize(("buy", "sell", "amounts_changed", "expected_status"), [
    ("1000", "1000", False, 200),
    ("1000", "1000", True, 422),
    ("1000", "1500", False, 200),
])
def test_allocation_form_uses_server_profit_to_choose_save_mode(
    seeded_client, seeded_db, headers, buy, sell, amounts_changed, expected_status,
):
    order_id = _order_with_profit(seeded_db, buy=buy, sell=sell)
    zero = buy == sell
    items = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "60" if zero else "20", "allocation_amount": "0" if zero else "100"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "0" if zero else "40", "allocation_amount": "0" if zero else "200"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "0", "allocation_amount": "0"},
        {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_rate": "40", "allocation_amount": None},
    ]
    missing = seeded_client.put(f"/api/orders/{order_id}/profit-allocations", headers=headers, json={"items": items})
    assert missing.status_code == 422
    response = seeded_client.put(f"/api/orders/{order_id}/profit-allocations", headers=headers, json={"items": items, "amounts_changed": amounts_changed})
    assert response.status_code == expected_status, response.text
    if expected_status == 200:
        row = next(item for item in response.json()["form_rows"] if item["allocation_type"] == "BUY")
        assert Decimal(row["allocation_rate"]) == Decimal("60" if zero else "20")
        assert Decimal(row["allocation_amount"]) == Decimal("0" if zero else "100")


def test_allocation_form_rejects_stale_order_profit(seeded_client, seeded_db, headers):
    order_id = _order_with_profit(seeded_db)
    items = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "100"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "200"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
        {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_amount": None},
    ]
    url = f"/api/orders/{order_id}/profit-allocations"
    stale = seeded_client.put(url, headers=headers, json={"items": items, "amounts_changed": True, "expected_order_profit": "400.00"})
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    current = seeded_client.put(url, headers=headers, json={"items": items, "amounts_changed": True, "expected_order_profit": "500.00"})
    assert current.status_code == 200, current.text


def test_rate_edited_form_preserves_rates_when_amounts_round_to_zero(seeded_client, seeded_db, headers):
    order_id = _order_with_profit(seeded_db, buy="1000.00", sell="1000.01")
    items = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "20", "allocation_amount": "0.00"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "20", "allocation_amount": "0.00"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "20", "allocation_amount": "0.00"},
        {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_rate": "40", "allocation_amount": None},
    ]
    response = seeded_client.put(f"/api/orders/{order_id}/profit-allocations", headers=headers, json={
        "items": items, "amounts_changed": False, "rates_changed": True, "expected_order_profit": "0.01",
    })
    assert response.status_code == 200, response.text
    from app.domain.trade_models.cashflow import OrderProfitAllocation
    saved = seeded_db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order_id)).all()
    assert sum((row.allocation_rate for row in saved), Decimal(0)) == Decimal("100.00")
    assert all(row.allocation_amount == 0 for row in saved)


def test_zero_profit_grouped_rates_survive_resaving(seeded_db):
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1000")
    seeded_db.get(Order, order_id).form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [1]}
    items = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "20"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "40"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "0"},
        {"allocation_type": "COMPANY", "role": "OWNER", "allocation_rate": "40"},
    ]
    policy_allocations.set_allocations(seeded_db, order_id, items=items)
    before = get_allocations_view(seeded_db, order_id)["totals_by_type"]
    for item in items:
        item["allocation_rate"] = str(before[item["allocation_type"]]["allocation_rate"])
        item["allocation_amount"] = None
    policy_allocations.set_allocations(seeded_db, order_id, items=items)
    assert get_allocations_view(seeded_db, order_id)["totals_by_type"] == before


def test_convert_on_loss_order_keeps_negative_direction(seeded_db):
    """亏损单换算同样以总利润为基数，方向随利润为负。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")  # 利润 -500
    # 亏损单 20% × -500 = -100
    assert convert_action_allocation(
        seeded_db, order_id, direction="RATE_TO_AMOUNT", value=Decimal("20")
    ) == Decimal("-100.00")
    # 反向：-100 / -500 = 20%
    assert convert_action_allocation(
        seeded_db, order_id, direction="AMOUNT_TO_RATE", value=Decimal("-100")
    ) == Decimal("20.00")


def test_action_rows_can_omit_company_when_company_rate_is_configured(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    assert order is not None
    order.form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [1]}

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "30"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "30"},
            {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "0"},
        ],
    )

    company = next(row for row in rows if row["allocation_type"] == "COMPANY")
    assert company["allocation_rate"] == "40.00"


def test_action_amount_rows_keep_configured_company_share(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    assert order is not None
    order.form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [1]}

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "33.33", "allocation_amount": "100"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "33.33", "allocation_amount": "100"},
            {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_rate": "0", "allocation_amount": "0"},
        ],
    )

    company = next(row for row in rows if row["allocation_type"] == "COMPANY")
    assert company["allocation_rate"] == "40.00"
    assert company["allocation_amount"] == "0.00"
    for negative_amount in ("-100", "-600"):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"allocation_type": "BUY", "user_id": 1, "role": "BUYER", "allocation_amount": "600"},
                {"allocation_type": "SELL", "user_id": 1, "role": "SALES", "allocation_amount": negative_amount},
                {"allocation_type": "OPERATION", "user_id": 1, "role": "SERVICE", "allocation_amount": "0"},
                {"allocation_type": "COMPANY", "role": "OWNER", "allocation_rate": "100" if negative_amount == "-600" else "0"},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "600"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "-100"},
            {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
        ])


def test_person_mode_allows_same_user_in_two_roles(seeded_db):
    """同一人可担任多个角色（对齐 DB 唯一约束 uq_order_profit_alloc），但同角色不可重复。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"user_id": 1, "role": "SALES", "allocation_rate": "30"},
            {"user_id": 1, "role": "SERVICE", "allocation_rate": "30"},
        ],
    )

    assert [row["role"] for row in rows if row["user_id"] is not None] == ["SALES", "SERVICE"]

    with pytest.raises(Validation, match="同一角色下不可重复分润"):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[
                {"user_id": 1, "role": "SALES", "allocation_rate": "30"},
                {"user_id": 1, "role": "SALES", "allocation_rate": "30"},
            ],
        )


def test_person_mode_assigns_one_name_the_remaining_personnel_rate(seeded_db):
    """按人模式可只有一名人员，公司比例不被覆盖。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    )

    assert len(rows) == 2
    assert rows[1]["allocation_rate"] == "40.00"
    assert rows[0]["allocation_rate"] == "60.00"
    assert rows[0]["allocation_amount"] == "0.00"
    assert rows[0]["total_rate"] == "100.00"


def test_person_mode_rejects_rate_above_available_personnel_share(seeded_db):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[
                {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
                {"user_id": 2, "role": "OWNER", "allocation_rate": "30"},
            ],
        )


def test_person_mode_accepts_amount_only(seeded_db):
    """按金额分润：金额落库，比例保持 0，合计校验改为金额口径。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": "120"},
            {"user_id": 2, "role": "OWNER", "allocation_amount": "180"},
        ],
    )

    assert [row["allocation_amount"] for row in rows if row["user_id"] is not None] == ["120.00", "180.00"]
    assert all(row["allocation_rate"] == "0.00" for row in rows if row["user_id"] is not None)
    assert rows[0]["total_amount"] == "300.00"


def test_person_mode_rejects_rate_and_amount_on_the_same_row(seeded_db):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "10", "allocation_amount": "100"}],
        )


def test_person_mode_amount_cannot_exceed_order_profit(seeded_db):
    """利润 500，填 600 必须拒绝——金额模式不能凭空超出可分利润。"""
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1500")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "600"}],
        )
    for negative_amount in ("-100", "-600"):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"user_id": 1, "role": "OWNER", "allocation_amount": "600"},
                {"user_id": 2, "role": "OWNER", "allocation_amount": negative_amount},
                {"user_id": None, "role": "OWNER", "allocation_rate": "100" if negative_amount == "-600" else "0"},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": "400"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "80"},
        ])
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "100"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "40"},
    ])
    report = commission_reconciliation(seeded_db)
    group = next(group for group in report["order_groups"] if group["order_id"] == order_id)
    assert group["profit_base"] == Decimal("500.00")
    small_order = _order_with_profit(seeded_db, buy="100", sell="100.05")
    policy_allocations.set_allocations(seeded_db, small_order, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "0.01"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "10"},
    ])
    small_group = next(group for group in commission_reconciliation(seeded_db)["order_groups"] if group["order_id"] == small_order)
    assert small_group["profit_base"] == Decimal("0.05")


def test_person_mode_amount_requires_positive_profit(seeded_db):
    """没有过账事件的订单没有利润，按金额分润应显式报错而不是记账 0。"""
    order = create_order(
        seeded_db, order_type="HS", owner_id=1, trade_date=D, actor="pytest"
    )

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "100"}]
        )


def test_person_mode_rejects_duplicate_people(seeded_db):
    order_id = _order_with_profit(seeded_db)

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[
                {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
                {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
            ],
        )


def test_person_mode_company_row_has_no_user(seeded_db):
    """姓名可为空表示公司归属，但最多一行。"""
    order_id = _order_with_profit(seeded_db)

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
            {"user_id": None, "role": "OWNER", "allocation_rate": "40"},
        ],
    )

    assert [row["user_id"] for row in rows] == [1, None]


def _latest_audit(seeded_db, entity_type: str, entity_id: str | int) -> AuditLog | None:
    return seeded_db.scalars(
        select(AuditLog)
        .where(AuditLog.entity_type == entity_type, AuditLog.entity_id == str(entity_id))
        .order_by(AuditLog.id.desc())
    ).first()


def test_person_allocation_writes_dedicated_audit_action(seeded_db):
    """分润审计单独成动作：不再混进 EXCEPTION_APPROVE（否则审计页按异常审批筛会串味）。"""
    order_id = _order_with_profit(seeded_db)

    policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "20"}],
    )

    order = seeded_db.get(Order, order_id)
    assert order is not None
    entry = _latest_audit(seeded_db, "order", order.order_no)
    assert entry is not None
    assert entry.action == AuditAction.PROFIT_ALLOCATION_SET.value
    assert entry.action != AuditAction.EXCEPTION_APPROVE.value


def test_commission_report_uses_amount_as_payable_base(seeded_db):
    """报表口径：填金额时直接取金额作为应付基数，不再乘利润比例。"""
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1500")
    policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "120"},
               {"user_id": 2, "role": "OWNER", "allocation_amount": "0"}],
    )

    report = commission_reconciliation(seeded_db)
    rows = [row for group in report["order_groups"] for row in group["orders"]]

    assert {row["user_id"]: row["profit_base"] for row in rows} == {1: Decimal("120.00"), 2: Decimal("180.00"), None: Decimal("200.00")}

    for buy, sell, expected, rates in (("100", "100.05", Decimal("0.05"), ("20", "20", "20")),
                                       ("100.05", "100", Decimal("-0.05"), ("16.66", "16.67", "16.67"))):
        small_order = _order_with_profit(seeded_db, buy=buy, sell=sell)
        policy_allocations.set_allocations(seeded_db, small_order, items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": rates[0]},
            {"user_id": 2, "role": "OWNER", "allocation_rate": rates[1]},
            {"user_id": 3, "role": "OWNER", "allocation_rate": rates[2]},
        ])
        report = commission_reconciliation(seeded_db)
        group = next(group for group in report["order_groups"] if group["order_id"] == small_order)
        assert group["profit_base"] == expected
        assert sum((row["profit_base"] for row in group["orders"]), Decimal("0")) == expected
        sign = Decimal("1") if expected > 0 else Decimal("-1")
        assert {row["user_id"]: row["profit_base"] for row in group["orders"]} == {
            1: sign * Decimal("0.01"), 2: sign * Decimal("0.01"), 3: sign * Decimal("0.01"), None: sign * Decimal("0.02"),
        }
        for detail in group["orders"]:
            if detail["user_id"] is None:
                continue
            personal = commission_reconciliation(seeded_db, user_id=detail["user_id"])
            personal_group = next(item for item in personal["order_groups"] if item["order_id"] == small_order)
            assert personal_group["profit_base"] == detail["profit_base"]


# ---- 亏损单分润（2026-11-05 用户裁决「亏损的时候分亏损」）----
# 亏损单按金额分润填负数，表示该人分担的亏损额。方向必须与订单盈亏一致，
# 且报表 base 取负值（`amount != 0` 判据；旧实现用 `> 0` 会把负数当未填而回退比例）。


def test_person_mode_allows_negative_amount_on_loss_order(seeded_db):
    """亏损单（利润 -500）人员分担剩余 -250，公司承担 -250。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")

    rows = policy_allocations.set_allocations(
        seeded_db,
        order_id,
        items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "-200"}],
    )

    assert [row["allocation_amount"] for row in rows if row["user_id"] is not None] == ["-250.00"]
    assert all(row["allocation_rate"] == "0.00" for row in rows if row["user_id"] is not None)

    report = commission_reconciliation(seeded_db)
    entries = [row for group in report["order_groups"] for row in group["orders"]]
    assert {row["user_id"]: row["profit_base"] for row in entries} == {1: Decimal("-250.00"), None: Decimal("-250.00")}


def test_person_mode_rejects_positive_amount_on_loss_order(seeded_db):
    """亏损单填正数等于把亏损记成收益，必须拒绝。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "300"}],
        )
    for positive_amount in ("100", "600"):
        with pytest.raises(Validation):
            policy_allocations.set_allocations(seeded_db, order_id, items=[
                {"user_id": 1, "role": "OWNER", "allocation_amount": "-600"},
                {"user_id": 2, "role": "OWNER", "allocation_amount": positive_amount},
                {"user_id": None, "role": "OWNER", "allocation_rate": "100" if positive_amount == "600" else "0"},
            ])
    with pytest.raises(Validation):
        policy_allocations.set_allocations(seeded_db, order_id, items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": "-400"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "80"},
        ])


def test_person_mode_rejects_over_shared_loss(seeded_db):
    """亏损 -500，合计 -600 属于超额分担，必须拒绝（按绝对值比较）。"""
    order_id = _order_with_profit(seeded_db, buy="1500", sell="1000")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "-600"}],
        )


def test_person_mode_rejects_negative_amount_on_profit_order(seeded_db):
    """盈利单填负数同样是方向错误，必须拒绝。"""
    order_id = _order_with_profit(seeded_db, buy="1000", sell="1500")

    with pytest.raises(Validation):
        policy_allocations.set_allocations(
            seeded_db,
            order_id,
            items=[{"user_id": 1, "role": "OWNER", "allocation_amount": "-300"}],
        )
