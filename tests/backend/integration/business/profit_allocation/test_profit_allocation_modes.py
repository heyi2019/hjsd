"""PROFIT-01 分润两种录入口径的契约测试。

口径（2026-10-26 用户裁决「不止可以填比例，也可以填金额，两个都选填」）：

- **按人模式**（items 不带 allocation_type）：每行一个姓名（user_id，空=公司归属），
  比例与金额都选填、同一行只能填一个。
  - 2026 年 10 月及之后的订单：公司占固定比例，未分配部分归最后一名人员。
- **按动作模式**（items 都带 allocation_type）：入库、售出、运营和公司四项。
"""

from __future__ import annotations

from datetime import date
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.business.inventory.account_create import create_account
from app.domain.foundation import AuditLog
from app.core.errors import Validation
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
    purchase_day = min(D, sale_date)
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
        form_extra={"business_responsible_ids": [1]},
        trade_date=purchase_day,
        actor="pytest",
        account_id=account.id,
    )
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(buy),
        occurred_on=purchase_day, actor="pytest", pool_id=1,
    )
    post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal(sell),
        occurred_on=sale_date, actor="pytest", pool_id=1, operator_user_ids=[1],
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
    from app.business.profit_allocation.rules.impact import affected_orders
    impact = affected_orders(seeded_db, None, "profit_allocation_rule_02", D, D, direction="PROFIT")
    assert (order_id in impact.unmatched_ids) is allowed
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
    from app.domain.notifications import Notification

    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
    ])
    order = seeded_db.get(Order, order_id)
    rows = seeded_db.scalars(select(Notification).where(
        Notification.entity_id == order.order_no,
        Notification.notification_type == "PROFIT_ALLOCATED",
    )).all()
    assert {row.recipient_user_id for row in rows} == {1, 2}
    assert len({row.notification_no for row in rows}) == 2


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


def test_displayed_seller_candidate_matches_save_validation_when_operator_missing(seeded_db):
    from app.business.profit_allocation.candidates import allocation_candidates, resolve_action_actor_ids
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {}
    for action in seeded_db.scalars(select(OrderEvent).where(OrderEvent.order_id == order_id)):
        action.operator_user_ids = []
        action.created_by = "seeduser2"
    seeded_db.flush()
    for kind in ("BUY", "SELL"):
        assert allocation_candidates(seeded_db, order)[kind] == resolve_action_actor_ids(seeded_db, order)[kind] == []
    assert all(not row["employee_ids"] for row in get_allocations_view(seeded_db, order_id)["form_rows"])


def test_trade_operator_defaults_flow_to_events_cashflows_and_allocation(seeded_db):
    """入库和售出事件、流水及分润默认取对应负责人，不取登记账号。"""
    from app.business.profit_allocation.candidates import allocation_candidates

    account = create_account(seeded_db, game_account="operator-defaults", business_mode="SELF",
                             inventory_type="RECOVERY", actor="seeduser1")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=D,
                         actor="seeduser1", account_id=account.id)
    order.form_extra = {"business_responsible_ids": [2, 3], "sell_responsible_ids": [3]}
    seeded_db.flush()
    for kind, amount, people in [("BUY", "100", [2, 3]), ("SELL", "150", [3])]:
        event, flow = post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount),
                                 occurred_on=D, actor="seeduser1", pool_id=1)
        assert event.operator_user_ids == flow.operator_user_ids == people
        assert allocation_candidates(seeded_db, order)[kind] == people
    order.form_extra = {"business_responsible_ids": [], "sell_responsible_ids": []}
    assert allocation_candidates(seeded_db, order) == {"BUY": [], "SELL": [], "OPERATION": [], "COMPANY": []}


def test_legacy_company_only_partial_rate_is_excluded_from_confirmed_total(seeded_db):
    order_id = _order_with_profit(seeded_db)
    seeded_db.add(OrderProfitAllocation(order_id=order_id, user_id=None, role="OWNER", allocation_type="COMPANY", allocation_rate=40))
    seeded_db.flush()
    report = commission_reconciliation(seeded_db, order_id=order_id)
    assert report["order_groups"][0]["needs_adjustment"] is True
    assert report["order_groups"][0]["profit_base"] is None
    assert report["total"]["profit_base"] == Decimal("0.00")
    assert report["pending_order_count"] == 1
    assert report["people_summary"] == []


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
    assert response.json()["unconfigured_order_count"] == 1
    assert response.json()["people_summary"] == []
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


def test_overallocated_after_profit_change_requires_manual_adjustment(seeded_db, seeded_client, headers):
    """公司比例不变而固定分润超额时，对账、导出和个人收益均保留待调整状态。"""
    from app.finance.cashflow.writes.create import create_cashflow
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_amount": "275"},
        {"user_id": 2, "role": "OWNER", "allocation_amount": "25"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                    amount="300", actor="pytest", order_id=order_id)
    view = get_allocations_view(seeded_db, order_id)
    assert view["needs_adjustment"] is True
    stored = seeded_db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order_id).order_by(OrderProfitAllocation.id)).all()
    assert stored[0].allocation_amount == Decimal("275")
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
    assert report["total"]["profit_base"] == Decimal("200")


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


def test_remainder_preserves_earlier_rates_when_profit_turns_into_loss(seeded_db):
    """盈亏公司比例相同时，盈利转亏损保留人员分润比例和末位余数。"""
    from app.business.profit_allocation.rules.save import save_rule
    from app.business.profit_allocation.rules.matching import list_rules
    from app.finance.cashflow.writes.create import create_cashflow

    rule = next(r for r in list_rules(seeded_db) if r.rule_type.endswith("02"))
    save_rule(seeded_db, rule_id=rule.id, rule_type=rule.rule_type, starts_on=rule.starts_on,
              ends_on=rule.ends_on, profit_rate=Decimal(40), loss_rate=Decimal(40), actor="pytest")
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
    ])
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                    amount="1000", actor="pytest", order_id=order_id)
    view = get_allocations_view(seeded_db, order_id)
    amounts = {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]}
    assert amounts == {1: Decimal("-50.00"), 2: Decimal("-250.00"), None: Decimal("-200.00")}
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
    assert rows[0] == {"allocation_type": "BUY", "employee_ids": [1, 2], "role": "BUYER", "allocation_rate": "20.00", "allocation_amount": "100.00"}
    assert rows[-1]["allocation_rate"] == "40.00"
    assert allocation_form_rows([], candidates, {}, Decimal("40.00"))[0]["employee_ids"] == [3]
    empty = [{"allocation_type": "BUY", "user_id": None, "role": "BUYER"}]
    assert allocation_form_rows(empty, candidates, {}, Decimal("40.00"))[0]["employee_ids"] == []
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
    order.form_extra = {"business_responsible_ids": [1, 1]}
    seeded_db.flush()
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    candidates = get_allocations_view(seeded_db, order_id, user=user)["action_candidates"]
    # 运营操作人 = 运营动作 + 交付操作人；此处仅有入库负责字段、无运营/交付，故为空。
    assert candidates == {"BUY": [1], "SELL": [2], "OPERATION": [], "COMPANY": []}
    response = seeded_client.get(f"/api/orders/{order_id}/profit-allocations", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json()["action_candidates"] == candidates
    order.form_extra = {}
    candidates = get_allocations_view(seeded_db, order_id, user=user)["action_candidates"]
    assert candidates == {"BUY": [2], "SELL": [2], "OPERATION": [], "COMPANY": []}
    sell.operator_user_ids = []
    seeded_db.flush()
    # 没有操作人时，展示与保存都留空。
    from app.business.profit_allocation.candidates import resolve_action_actor_ids
    assert get_allocations_view(seeded_db, order_id, user=user)["action_candidates"]["SELL"] == resolve_action_actor_ids(seeded_db, order)["SELL"]


def test_operation_candidates_only_from_operate_events(seeded_db):
    """运营操作人取运营动作（OPERATE）+交付动作的操作人，不混入返点(REBATE)。"""
    from app.business.profit_allocation.candidates import allocation_candidates

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {}
    seeded_db.add(OrderEvent(order_id=order_id, event_no="OP-REBATE", event_type="REBATE", amount=0,
                             occurred_on=date(2026, 6, 3), is_posted=True, operator_user_ids=[2],
                             created_by="pytest", updated_by="pytest"))
    seeded_db.add(OrderEvent(order_id=order_id, event_no="OP-OPERATE", event_type="OPERATE", amount=0,
                             occurred_on=date(2026, 6, 4), is_posted=True, operator_user_ids=[3],
                             created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    candidates = allocation_candidates(seeded_db, order)
    assert candidates["OPERATION"] == [3]
    # 返点登记人 [2] 不得混入运营操作人。
    assert 2 not in candidates["OPERATION"]


def test_operation_candidates_include_delivery_responsibles(seeded_db):
    """无运营动作时，运营操作人回退到交付操作人（买号交付优先，卖号交付次之）。"""
    from app.business.profit_allocation.candidates import allocation_candidates

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    # 买号交付操作人 [4] 优先于入库兜底 [1]
    order.form_extra = {"business_responsible_ids": [1], "delivery_responsible_ids": [4]}
    seeded_db.flush()
    assert allocation_candidates(seeded_db, order)["OPERATION"] == [4]
    # 无买号交付时，回退到卖号交付操作人 [5]
    order.form_extra = {"business_responsible_ids": [1], "sell_delivery_responsible_ids": [5]}
    seeded_db.flush()
    assert allocation_candidates(seeded_db, order)["OPERATION"] == [5]


def test_grouped_allocation_derives_responsible_ids_on_server(seeded_db):
    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "100"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "200"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
    ], form_extra={"business_responsible_ids": [999], "sell_delivery_responsible_ids": [999]})
    # 不接受通过分润扩展值改写入库归属。
    assert order.form_extra["business_responsible_ids"] == [1]
    assert order.form_extra["sell_responsible_ids"] == [1]
    # 运营默认不覆盖：operation_responsible_ids 不回写（保持未写入）。
    assert "operation_responsible_ids" not in order.form_extra
    # 售出覆盖的是 sell_responsible_ids，不触碰交付操作人快照。
    assert order.form_extra.get("sell_delivery_responsible_ids") == [999]


def test_sell_candidates_prefer_sell_responsible_ids(seeded_db):
    """售出收益人首选分润覆盖字段 sell_responsible_ids，无覆盖值回退 SELL 事件操作人。"""
    from app.business.profit_allocation.candidates import allocation_candidates

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    order.form_extra = {"sell_responsible_ids": [2]}
    seeded_db.flush()
    assert allocation_candidates(seeded_db, order)["SELL"] == [2]
    order.form_extra = {}
    seeded_db.flush()
    assert allocation_candidates(seeded_db, order)["SELL"] == [1]


def test_override_allowed_controls_writeback(seeded_db):
    """仅售出默认覆盖；改 override_allowed 后回写行为随之变化。"""
    from app.domain.trade_models.form_config import OrderFormField
    from app.settings.field_definitions.catalog_seed import seed_allocation_override_fields

    seed_allocation_override_fields(seeded_db, actor="pytest")
    seeded_db.flush()

    order_id = _order_with_profit(seeded_db)
    order = seeded_db.get(Order, order_id)
    items = [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "100"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "200"},
        {"allocation_type": "OPERATION", "employee_ids": [1], "role": "SERVICE", "allocation_amount": "0"},
    ]
    order.form_extra = {"business_responsible_ids": [2, 3]}
    policy_allocations.set_allocations(seeded_db, order_id, items=items)
    assert order.form_extra["business_responsible_ids"] == [2, 3]
    assert order.form_extra["sell_responsible_ids"] == [1]
    assert "operation_responsible_ids" not in order.form_extra

    # 运营改为允许覆盖 → 回写 operation_responsible_ids。
    op_row = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "ALLOCATION",
        OrderFormField.field_key == "operation_responsible_ids",
    ))
    op_row.override_allowed = True
    seeded_db.flush()
    policy_allocations.set_allocations(seeded_db, order_id, items=items)
    assert order.form_extra["operation_responsible_ids"] == [1]

    # 售出改为不允许覆盖 → 分润不再回写 sell_responsible_ids。
    sell_row = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "ALLOCATION",
        OrderFormField.field_key == "sell_responsible_ids",
    ))
    sell_row.override_allowed = False
    seeded_db.flush()
    order.form_extra = {key: value for key, value in order.form_extra.items() if key != "sell_responsible_ids"}
    seeded_db.flush()
    policy_allocations.set_allocations(seeded_db, order_id, items=items)
    assert "sell_responsible_ids" not in order.form_extra


def test_allocation_view_returns_override_flags(seeded_db):
    """视图返回各档位覆盖开关，未配置回退默认（售出开、入库与运营关）。"""
    from app.domain.trade_models.form_config import OrderFormField
    from app.settings.field_definitions.catalog_seed import seed_allocation_override_fields

    order_id = _order_with_profit(seeded_db)
    assert get_allocations_view(seeded_db, order_id)["override_flags"] == {
        "BUY": False, "SELL": True, "OPERATION": False,
    }

    seed_allocation_override_fields(seeded_db, actor="pytest")
    seeded_db.flush()
    op_row = seeded_db.scalar(select(OrderFormField).where(
        OrderFormField.order_type_code == "ALLOCATION",
        OrderFormField.field_key == "operation_responsible_ids",
    ))
    op_row.override_allowed = True
    seeded_db.flush()
    assert get_allocations_view(seeded_db, order_id)["override_flags"]["OPERATION"] is True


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


def _latest_audit(seeded_db, entity_type: str, entity_id: str | int) -> AuditLog | None:
    return seeded_db.scalars(
        select(AuditLog)
        .where(AuditLog.entity_type == entity_type, AuditLog.entity_id == str(entity_id))
        .order_by(AuditLog.id.desc())
    ).first()


# ---- 亏损单分润（2026-11-05 用户裁决「亏损的时候分亏损」）----
# 亏损单按金额分润填负数，表示该人分担的亏损额。方向必须与订单盈亏一致，
# 且报表 base 取负值（`amount != 0` 判据；旧实现用 `> 0` 会把负数当未填而回退比例）。


# ---- 金额口径收敛：可分配利润 / 公司金额 / 末位接收人单一真相源 ----


def test_company_and_personnel_amounts_conserve_profit():
    from app.business.profit_allocation.terms import allocatable_profit_for, company_amount_for

    # 50.005 舍入边界：直接乘会算出 公司+人员 = 100.02，反推才守恒
    profit = Decimal("100.01")
    rate = Decimal("50.00")
    personnel = allocatable_profit_for(profit, rate)
    company = company_amount_for(profit, rate)
    assert personnel == Decimal("50.01")
    assert company == Decimal("50.00")
    assert personnel + company == profit


def test_remainder_goes_to_last_staff_by_id(seeded_db):
    order_id = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, order_id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "10"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "20"},
    ])
    rows = seeded_db.scalars(
        select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == order_id)
    ).all()
    staff = [row for row in rows if row.user_id is not None]
    # 落库顺序保持提交顺序（user_id 1 在前、2 在后）
    assert [row.user_id for row in staff] == [1, 2]
    # 末位 = id 最大的 staff 行（写入端余数接收人）
    assert max(staff, key=lambda row: row.id).user_id == 2
    # 读取端复现：公司占 40%，1 拿 10%（50），2 名义 20%（100）+ 余数 150 = 250
    view = get_allocations_view(seeded_db, order_id)
    amounts = {row["user_id"]: Decimal(row["allocation_amount"]) for row in view["items"]}
    assert amounts == {1: Decimal("50.00"), 2: Decimal("250.00"), None: Decimal("200.00")}


@pytest.mark.parametrize("kind,mode,stock,profit", [
    ("HS", "SELF", "RECOVERY", "50.03"), ("HS", "SELF", "RECOVERY", "-50.03"),
    ("TH", "DISTRIBUTION", "PICKUP", "50.03"), ("TH", "DISTRIBUTION", "PICKUP", "-50.03"),
    ("DG", "DISTRIBUTION", "CONSIGNMENT", "50.03"),
])
def test_new_order_operator_and_share_consistency(seeded_db, kind, mode, stock, profit):
    """新单入库、售出和运营分工，盈利与亏损的尾差、对账、工资、本人收益和审计一致。"""
    from app.business.profit_allocation.candidates import allocation_candidates
    from app.core.security import CurrentUser
    from app.finance.payroll.periods import commission_period_for_day
    from app.finance.payroll.reading import period_commissions
    from app.operations.reports.commission import personal_commission_total

    db = seeded_db
    day = date(2026, 12, 18)
    account = create_account(db, game_account="fresh-share", business_mode=mode, inventory_type=stock, actor="seeduser1")
    order = create_order(db, order_type=kind, form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="seeduser1", account_id=account.id)
    order.form_extra = {"business_responsible_ids": [2], "sell_responsible_ids": [3], "operation_responsible_ids": [2]}
    db.flush()
    cost = 0 if kind == "DG" else 100
    events = [("BUY", cost, 2)] if cost else []
    events.append(("SELL", Decimal(profit) + cost, 3))
    for action, amount, uid in events:
        event, flow = post_event(db, order.id, event_type=action, amount=Decimal(amount),
                                 occurred_on=day, actor="seeduser1", pool_id=1)
        assert event.operator_user_ids == flow.operator_user_ids == [uid]
    people = allocation_candidates(db, order)
    assert people == {"BUY": [2], "SELL": [3], "OPERATION": [2], "COMPANY": []}
    items = [{"allocation_type": action, "employee_ids": people[action], "allocation_rate": rate}
             for action, rate in [("BUY", "20"), ("SELL", "23"), ("OPERATION", "0")]]
    with pytest.raises(Validation, match="必须包含"):
        policy_allocations.set_allocations(db, order.id, items=items[:1])
    assert allocation_candidates(db, order) == people
    policy_allocations.set_allocations(db, order.id, items=items, actor="seeduser1")
    db.commit()
    view = get_allocations_view(db, order.id)

    def by_employee(rows, key):
        amounts = {}
        for row in rows:
            uid = row["user_id"]
            amounts[uid] = amounts.get(uid, Decimal(0)) + Decimal(row[key])
        return amounts

    totals = by_employee(view["items"], "allocation_amount")
    expected = {2: Decimal("18.51"), 3: Decimal("11.51"), None: Decimal("20.01")} if Decimal(profit) > 0 else {
        2: Decimal("-13.51"), 3: Decimal("-11.51"), None: Decimal("-25.01")}
    assert totals == expected
    assert sum(totals.values()) == Decimal(profit)
    report = commission_reconciliation(db, order_id=order.id)
    assert by_employee(report["order_groups"][0]["orders"], "profit_base") == totals
    assert {r["user_id"]: (r["profit_base"], r["order_count"]) for r in report["people_summary"]} == {
        uid: (totals[uid], 1) for uid in (2, 3)}

    period = commission_period_for_day(db, day, previous=False)
    payroll = period_commissions(db, period)
    salaries = {r["user_id"]: Decimal(r["profit"]) for r in payroll["items"]}
    for uid in [2, 3]:
        user = CurrentUser.build(id=uid, username=f"seeduser{uid}", roles=["ADMIN"], owner_scope="ALL")
        assert personal_commission_total(db, user=user, from_date=day, to_date=day) == salaries[uid] == totals[uid]
    logs = db.scalars(select(AuditLog).where(AuditLog.entity_id == order.order_no,
        AuditLog.action == "PROFIT_ALLOCATION_SET")).all()
    assert len(logs) == 1
    assert {r["user_id"]: Decimal(r["delta"]) for r in logs[0].after_json["share_changes"]} == totals
