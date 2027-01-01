"""PROFIT-01 分润两种录入口径的契约测试。

口径（2026-10-26 用户裁决「不止可以填比例，也可以填金额，两个都选填」）：

- **按人模式**（items 不带 allocation_type）：每行一个姓名（user_id，空=公司归属），
  比例与金额都选填、同一行只能填一个。
  - 规则二按盈亏匹配有效期内的公司比例，未分配部分归最后一名人员。
- **按动作模式**（items 都带 allocation_type）：入库、售出、运营和公司四项。
"""


from __future__ import annotations

from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import event, select

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation import write as policy_allocations
from app.business.profit_allocation.view import get_allocations_view
from app.domain.foundation import AuditLog
from app.domain.trade_models.cashflow import OrderProfitAllocation
from app.domain.trade_models.order import Order
from app.operations.reports.commission import commission_reconciliation
from app.operations.reports.profit import order_profit_detail


D = date(2026, 10, 17)


def _order_with_profit(seeded_db, *, buy: str = "1000", sell: str = "1500", sale_date: date = D,
                       entry_date: date | None = None, pickup: bool = False) -> int:
    """造一单有已过账 BUY/SELL 的订单，利润 = sell - buy。"""
    purchase_day = min(D, sale_date)
    account = create_account(
        seeded_db,
        game_account=f"alloc-{buy}-{sell}",
        business_mode="DISTRIBUTION" if pickup else "SELF",
        inventory_type="PICKUP" if pickup else "RECOVERY",
        actor="pytest",
    )
    order = create_order(
        seeded_db,
        order_type="TH" if pickup else "HS",
        form_extra={"business_responsible_ids": [1]},
        trade_date=purchase_day,
        actor="pytest",
        account_id=account.id,
    )
    account.inventory_entry_at = datetime.combine(entry_date or purchase_day, datetime.min.time())
    seeded_db.flush()
    post_event(
        seeded_db, order.id, event_type="BUY", amount=Decimal(buy),
        occurred_on=purchase_day, actor="pytest", pool_id=1,
    )
    post_event(
        seeded_db, order.id, event_type="SELL", amount=Decimal(sell),
        occurred_on=sale_date, actor="pytest", pool_id=1, operator_user_ids=[1],
    )
    return order.id


@contextmanager
def _profit_reads(seeded_db):
    reads = []

    def capture(_conn, _cursor, statement, *_args):
        sql = statement.lower()
        if "from cashflow" in sql and "sum(" in sql:
            reads.append(sql)

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        yield reads
    finally:
        event.remove(connection, "before_cursor_execute", capture)


def _latest_audit(seeded_db, entity_type: str, entity_id: str | int) -> AuditLog | None:
    return seeded_db.scalars(
        select(AuditLog)
        .where(AuditLog.entity_type == entity_type, AuditLog.entity_id == str(entity_id))
        .order_by(AuditLog.id.desc())
    ).first()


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
    url = f"/api/orders/{order_id}/profit-allocations"
    revision = seeded_client.get(url, headers=headers).json()["revision"]
    with _profit_reads(seeded_db) as reads:
        response = seeded_client.put(url, headers=headers, json={
            "items": items, "amounts_changed": field == "allocation_amount", "rates_changed": field == "allocation_rate",
            "expected_order_profit": "500.00", "expected_revision": revision,
            "remainder_recipient": {"allocation_type": "SELL", "user_id": 1},
        })
    assert response.status_code == 200, response.text
    view = response.json()
    amounts = {(row["allocation_type"], row["user_id"]): Decimal(row["allocation_amount"]) for row in view["items"]}
    assert amounts == {("BUY", 1): Decimal("50"), ("SELL", 1): Decimal("250"),
                       ("OPERATION", 2): Decimal("0"), ("COMPANY", None): Decimal("200")}
    assert view["remainder_recipient"] == {"allocation_type": "SELL", "user_id": 1}
    # 写前校验与写入使用同一份锁后利润，响应独立回读一次。
    assert len(reads) == 2


def test_rule_update_rejects_stale_snapshot(seeded_client, seeded_db, headers):
    url = "/api/profit-allocation/rules"
    original = next(rule for rule in seeded_client.get(url, headers=headers).json() if rule["rule_type"] == "profit_allocation_rule_02")
    snapshot = {key: original[key] for key in ("rule_type", "starts_on", "ends_on", "profit_rate", "loss_rate")}
    first = {**snapshot, "profit_rate": "35", "expected": snapshot}
    assert seeded_client.put(f"{url}/{original['id']}", headers=headers, json=first).status_code == 200
    stale = seeded_client.put(f"{url}/{original['id']}", headers=headers, json={**snapshot, "loss_rate": "45", "expected": snapshot})
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    current = next(rule for rule in seeded_client.get(url, headers=headers).json() if rule["id"] == original["id"])
    assert current["profit_rate"] == "35.00" and current["loss_rate"] == "50.00"


def test_rule_effective_periods_cannot_overlap_and_preserve_sale_time_rates(seeded_client, seeded_db, headers):
    url = "/api/profit-allocation/rules"
    initial = seeded_client.get(url, headers=headers)
    assert initial.status_code == 200, initial.text
    rules = initial.json()
    assert [row["rule_type"] for row in rules] == ["profit_allocation_rule_01", "profit_allocation_rule_02"]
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


def test_removed_rule_three_cannot_be_created(seeded_client, seeded_db, headers):
    from app.domain.trade_models.profit_rule import ProfitAllocationRule
    rule = seeded_db.scalar(select(ProfitAllocationRule).where(ProfitAllocationRule.rule_type == 'profit_allocation_rule_02'))
    rule.ends_on = date(2026, 12, 31)
    seeded_db.flush()
    response = seeded_client.post('/api/profit-allocation/rules', headers=headers, json={
        'rule_type': 'profit_allocation_rule_03', 'starts_on': '2027-01-01',
        'ends_on': None, 'profit_rate': None, 'loss_rate': None,
    })
    assert response.status_code == 422


def test_rule_two_rescales_fixed_staff_shares(seeded_client, seeded_db, headers):
    """修改规则二时盈利与亏损订单按原人员金额权重增减。"""
    gain = _order_with_profit(seeded_db, sell="2000")
    loss = _order_with_profit(seeded_db, buy="2000", sell="1000")
    for oid, first, last in [(gain, "200", "400"), (loss, "-200", "-300")]:
        policy_allocations.set_allocations(seeded_db, oid, items=[
            {"user_id": 1, "role": "OWNER", "allocation_amount": first},
            {"user_id": 2, "role": "OWNER", "allocation_amount": last},
        ])
    url = "/api/profit-allocation/rules"
    rule = next(r for r in seeded_client.get(url, headers=headers).json() if r["rule_type"].endswith("02"))
    payload = {k: rule[k] for k in ("rule_type", "starts_on", "ends_on")}
    response = seeded_client.put(f"{url}/{rule['id']}", headers=headers,
                                 json={**payload, "profit_rate": "30", "loss_rate": "60"})
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    groups = commission_reconciliation(seeded_db)["order_groups"]
    amounts = {g["order_id"]: {r["user_id"]: r["profit_base"] for r in g["orders"]} for g in groups}
    assert amounts[gain] == {None: 300, 1: Decimal("233.33"), 2: Decimal("466.67")}
    assert amounts[loss] == {None: -600, 1: -160, 2: -240}
    audit = _latest_audit(seeded_db, "profit_allocation_rule", rule["id"])
    assert audit.after_json["rescaled_orders"] == 2
    for oid, prior in ((gain, "200.00"), (loss, "-200.00")):
        entry = _latest_audit(seeded_db, "order", seeded_db.get(Order, oid).order_no)
        assert entry.reason == "规则自动重算" and entry.actor == audit.actor
        assert entry.request_id == audit.request_id
        assert entry.before_json["allocations"][0]["resolved_amount"] == prior
        assert {r["user_id"]: Decimal(r["resolved_amount"]) for r in entry.after_json["allocations"]} == amounts[oid]
        assert all(r["name"] for r in entry.after_json["allocations"])
    assert audit.before_json["profit_rate"] == "40.00"
    assert audit.after_json["profit_rate"] == "30.00"


def test_ledger_locked_allocations_skip_recalculation_and_keep_live_profit(
    seeded_client, seeded_db, headers, monkeypatch,
):
    """工资快照固定人员分润，台账仅为当前页的锁定单重读实时利润。"""
    from app.business.profit_allocation import ledger_status
    from app.domain.payroll import PayrollOrderLock
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.payroll.order_locks import lock_orders

    active, older, latest = [_order_with_profit(seeded_db, sell=sell) for sell in ("1500", "1600", "1700")]
    for oid in (active, older, latest):
        policy_allocations.set_allocations(seeded_db, oid, items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
        ])
    lock_orders(seeded_db, [older, latest], month=date(2026, 10, 16), actor="pytest")
    seeded_db.add(Cashflow(flow_no="after-payroll", pool_id=1, occurred_on=D, direction="OUT", category="OTHER",
                           amount=Decimal("800.01"), order_id=latest, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    lock = seeded_db.scalar(select(PayrollOrderLock).where(PayrollOrderLock.order_id == latest))
    assert Decimal(lock.snapshot["profit"]) == Decimal("700.00")
    assert Decimal(lock.snapshot["amounts"]["1"]) == Decimal("420.00")
    profits, distributed = [], []
    match_rules = ledger_status.rules_for_orders
    snapshots = []

    def record_matching(db, orders, **kwargs):
        snapshots.append(kwargs.get("lock_snapshots"))
        return match_rules(db, orders, **kwargs)

    monkeypatch.setattr(ledger_status, "rules_for_orders", record_matching)
    aggregate = ledger_status.order_cashflow_profit_by_order
    distribute = ledger_status.distribution_for_rule

    def record_profits(db, *, order_ids):
        profits.extend(order_ids)
        return aggregate(db, order_ids=order_ids)

    def record_distribution(rows, *args):
        distributed.append(rows[0].order_id)
        return distribute(rows, *args)

    monkeypatch.setattr(ledger_status, "order_cashflow_profit_by_order", record_profits)
    monkeypatch.setattr(ledger_status, "distribution_for_rule", record_distribution)
    params = {"allocation_status": "allocated", "include_summary": True, "limit": 1}
    response = seeded_client.get("/api/orders", headers=headers, params=params)
    assert response.status_code == 200, response.text
    page = response.json()
    assert page["total"] == page["summary"]["total_count"] == 3
    row, = page["items"]
    assert (row["id"], row["allocation_status"], row["profit_rule"]) == (
        latest, "allocated", lock.snapshot["rule_type"],
    )
    assert Decimal(row["profit_base"]) == Decimal("-100.01")
    assert sorted(profits) == sorted([active, latest])
    assert distributed == [active]
    profits.clear()
    distributed.clear()
    pending = seeded_client.get("/api/orders", headers=headers, params={**params, "allocation_status": "pending"})
    assert pending.status_code == 200, pending.text
    assert pending.json()["total"] == pending.json()["summary"]["total_count"] == 0
    assert profits == distributed == [active]
    assert snapshots[-1] == {}
    view = get_allocations_view(seeded_db, latest)
    assert not view["allocation_allowed"]
    assert {r["user_id"]: Decimal(r["allocation_amount"]) for r in view["items"]} == {None: 280, 1: 420}

    # 旧快照缺少公司比例时走原有判定。即使有完整快照，未结束的分期也不能进入已分润。
    legacy = seeded_db.scalar(select(PayrollOrderLock).where(PayrollOrderLock.order_id == older))
    legacy.snapshot = {key: value for key, value in legacy.snapshot.items() if key != "company_rate"}
    seeded_db.get(Order, latest).status = "INSTALLMENT"
    seeded_db.flush()
    distributed.clear()
    snapshots.clear()
    filtered = seeded_client.get("/api/orders", headers=headers, params=params)
    assert filtered.status_code == 200, filtered.text
    assert filtered.json()["total"] == filtered.json()["summary"]["total_count"] == 2
    assert filtered.json()["items"][0]["id"] == older
    assert distributed == [active, older]
    assert snapshots[0] is None


@pytest.mark.parametrize("field", ["allocation_amount", "allocation_rate"])
def test_rule_two_round_trip_keeps_last_confirmed_weights(seeded_client, seeded_db, headers, field):
    """单分尾差、全额归公司和恢复原比例，均不能覆盖最后一次人工确认的人员份额。"""
    oid = _order_with_profit(seeded_db, sell="1100")
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": uid, "role": "OWNER", field: "30"} for uid in (1, 2)
    ])
    url = "/api/profit-allocation/rules"
    rule = next(r for r in seeded_client.get(url, headers=headers).json() if r["rule_type"].endswith("02"))
    for rate, expected in [
        ("99.99", [Decimal("0.01"), 0, Decimal("99.99")]), ("40", [30, 30, 40]),
        ("100", [0, 0, 100]), ("40", [30, 30, 40]),
    ]:
        original = {key: value for key, value in rule.items() if key != "id"}
        response = seeded_client.put(f"{url}/{rule['id']}", headers=headers, json={
            **original, "direction": "PROFIT", "profit_rate": rate, "loss_rate": None, "expected": original,
        })
        assert response.status_code == 200, response.text
        rule = response.json()
        seeded_db.expire_all()
        group, = commission_reconciliation(seeded_db)["order_groups"]
        assert {row["user_id"]: row["profit_base"] for row in group["orders"]} == dict(zip((1, 2, None), expected))
        assert _latest_audit(seeded_db, "profit_allocation_rule", rule["id"]).after_json["rescaled_orders"] == 1
        stored = seeded_db.scalars(select(OrderProfitAllocation).where(
            OrderProfitAllocation.order_id == oid, OrderProfitAllocation.user_id.is_not(None),
        )).all()
        assert [getattr(row, field) for row in stored] == [30, 30]


def test_rule_two_restores_weights_after_full_company_share(seeded_client, seeded_db, headers):
    """公司比例经过 100% 后恢复原权重，已结算订单沿用工资快照。"""
    from app.finance.payroll.order_locks import lock_orders

    active = _order_with_profit(seeded_db)
    locked = _order_with_profit(seeded_db, sell="1600")
    for oid in (active, locked):
        policy_allocations.set_allocations(seeded_db, oid, items=[
            {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
            {"user_id": 2, "role": "OWNER", "allocation_rate": "40"},
        ])
    lock_orders(seeded_db, [locked], month=date(2026, 10, 1), actor="pytest")
    url = "/api/profit-allocation/rules"
    rule = next(r for r in seeded_client.get(url, headers=headers).json() if r["rule_type"].endswith("02"))
    payload = {k: rule[k] for k in ("rule_type", "starts_on", "ends_on", "loss_rate")}
    for rate, expected in [("100", [0, 0, 500]), ("10", [150, 300, 50])]:
        response = seeded_client.put(f"{url}/{rule['id']}", headers=headers, json={**payload, "profit_rate": rate})
        assert response.status_code == 200, response.text
        seeded_db.expire_all()
        audit = _latest_audit(seeded_db, "profit_allocation_rule", rule["id"])
        assert audit.after_json["rescaled_orders"] == 1
        view = get_allocations_view(seeded_db, active)
        assert not view["needs_adjustment"]
        assert [Decimal(r["allocation_amount"]) for r in view["items"]] == expected
        assert get_allocations_view(seeded_db, locked)["company_rate"] == Decimal(40)
        group = next(g for g in commission_reconciliation(seeded_db)["order_groups"] if g["order_id"] == locked)
        assert {r["user_id"]: r["profit_base"] for r in group["orders"]} == {1: 120, 2: 240, None: 240}


def test_loss_entry_rule_and_outbound_payroll_period(seeded_client, seeded_db, headers):
    """跨期亏损按入库日匹配和重算，利润报表、分润对账和工资按出库日归期。"""
    from app.business.profit_allocation.rules.save import save_rule
    from app.business.profit_allocation.rules.matching import list_rules

    early = next(r for r in list_rules(seeded_db) if r.rule_type.endswith("02"))
    close = date(2026, 10, 31)
    save_rule(seeded_db, rule_id=early.id, rule_type=early.rule_type, starts_on=early.starts_on,
              ends_on=close, profit_rate=Decimal(40), loss_rate=Decimal(50), actor="pytest")
    late = save_rule(seeded_db, rule_type=early.rule_type, starts_on=date(2026, 11, 1), ends_on=None,
                     profit_rate=Decimal(25), loss_rate=Decimal(75), actor="pytest")
    sale = date(2026, 11, 17)
    oid = _order_with_profit(seeded_db, sell="600", entry_date=close, sale_date=sale)
    order = seeded_db.get(Order, oid)
    assert order.profit_rule_id == early.id
    order.profit_rule_id = late.id  # 历史订单曾按出库日期绑定
    seeded_db.flush()
    view = get_allocations_view(seeded_db, oid)
    assert view["company_rate"] == 50 and view["sale_date"] == sale
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "30"},
    ])
    assert order.profit_rule_id == early.id
    save_rule(seeded_db, rule_id=early.id, rule_type=early.rule_type, starts_on=early.starts_on,
              ends_on=close, profit_rate=Decimal(40), loss_rate=Decimal(60), actor="pytest")
    report = commission_reconciliation(seeded_db, from_date=sale, to_date=sale)
    group = next(g for g in report["order_groups"] if g["order_id"] == oid)
    assert group["outbound_date"] == sale
    assert {r["user_id"]: r["profit_base"] for r in group["orders"]} == {None: -240, 1: -64, 2: -96}
    assert not order_profit_detail(seeded_db, from_date=close, to_date=close)["items"]
    assert order_profit_detail(seeded_db, from_date=sale, to_date=sale)["items"][0]["net_profit"] == -400
    for period, expected in [("2026-10-16", 0), ("2026-11-16", -64)]:
        response = seeded_client.get(f"/api/payroll/periods/{period}", headers=headers)
        assert response.status_code == 200, response.text
        employees = {r["user_id"]: r for r in response.json()["items"]}
        if period == "2026-10-16":
            assert 1 not in employees
        else:
            assert Decimal(employees[1]["profit"]) == expected
            assert employees[1]["orders"][0]["direction"] == "LOSS"


def test_profit_sign_switches_rule_without_moving_sale_date(seeded_db):
    """盈利和零利润匹配出库日，后续支出使订单转亏后改用入库日的逐单比例。"""
    from app.domain.trade_models.cashflow import Cashflow

    oid = _order_with_profit(seeded_db, entry_date=date(2026, 9, 30))
    for expense, expected in [(0, "02"), (500, "02"), (10, "01")]:
        if expense:
            seeded_db.add(Cashflow(flow_no=f"test-sign-{expense}", pool_id=1, occurred_on=D, direction="OUT",
                                   category="OTHER", amount=Decimal(expense), order_id=oid,
                                   created_by="pytest", updated_by="pytest"))
            seeded_db.flush()
        view = get_allocations_view(seeded_db, oid)
        assert view["profit_rule"].endswith(expected) and view["sale_date"] == D
    assert view["company_rate_editable"] and view["company_rate"] is None
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "70"},
        {"user_id": None, "role": "OWNER", "allocation_rate": "30"},
    ])
    assert get_allocations_view(seeded_db, oid)["allocatable_profit"] == -7


def test_loss_in_entry_gap_waits_for_entry_rule(seeded_client, seeded_db, headers):
    """入库日断档时亏损订单不能套用出库规则，补齐后按入库日匹配。"""
    from app.business.profit_allocation.rules.matching import list_rules
    from app.business.profit_allocation.rules.save import save_rule
    from app.core.errors import Validation

    current = next(r for r in list_rules(seeded_db) if r.rule_type.endswith("02"))
    save_rule(seeded_db, rule_id=current.id, rule_type=current.rule_type, starts_on=date(2026, 10, 5),
              ends_on=None, profit_rate=Decimal(40), loss_rate=Decimal(50), actor="pytest")
    oid = _order_with_profit(seeded_db, sell="900", entry_date=date(2026, 10, 2))
    order = seeded_db.get(Order, oid)
    assert order.profit_rule_id is None
    assert not get_allocations_view(seeded_db, oid)["rule_configured"]
    with pytest.raises(Validation, match="入库日期"):
        policy_allocations.set_allocations(seeded_db, oid, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "50"}])
    added = save_rule(seeded_db, rule_type=current.rule_type, starts_on=date(2026, 10, 1),
                      ends_on=date(2026, 10, 4), profit_rate=Decimal(20), loss_rate=Decimal(35), actor="pytest")
    assert order.profit_rule_id == added.id
    order.profit_rule_id = current.id
    seeded_db.flush()
    detail = seeded_client.get(f"/api/orders/{oid}", headers=headers).json()
    assert detail["profit_rule_id"] == added.id
    assert get_allocations_view(seeded_db, oid)["company_rate"] == 35
    with pytest.raises(Validation, match="不能排除"):
        save_rule(seeded_db, rule_id=added.id, rule_type=added.rule_type, starts_on=date(2026, 10, 3),
                  ends_on=added.ends_on, profit_rate=Decimal(20), loss_rate=Decimal(35), actor="pytest")


def test_settled_loss_keeps_rule_when_entry_date_changes(seeded_db):
    """工资锁定后修改入库日期，已结算亏损单保留结算时的规则和比例。"""
    from app.business.profit_allocation.rules.matching import assign_sale_rule
    from app.domain.trade_models.account import Account
    from app.finance.payroll.order_locks import lock_orders

    oid = _order_with_profit(seeded_db, sell="800")
    order = seeded_db.get(Order, oid)
    original_id = order.profit_rule_id
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
    ])
    lock_orders(seeded_db, [oid], month=date(2026, 10, 16), actor="pytest")
    seeded_db.get(Account, order.account_id).inventory_entry_at = datetime(2026, 9, 30, 16)
    seeded_db.flush()
    assign_sale_rule(seeded_db, order, D)
    assert order.profit_rule_id == original_id
    assert get_allocations_view(seeded_db, oid)["company_rate"] == 50


def _historical_loss(seeded_db, entry_rate, items, *, sell="600"):
    """按出库期保存历史分润，再还原跨期的实际入库时间。"""
    from app.business.profit_allocation.rules.save import save_rule
    from app.business.profit_allocation.rules.matching import list_rules
    from app.domain.trade_models.account import Account

    early = next(r for r in list_rules(seeded_db) if r.rule_type.endswith("02"))
    params = dict(rule_id=early.id, rule_type=early.rule_type, starts_on=early.starts_on,
                  ends_on=date(2026, 10, 31), profit_rate=Decimal(40), actor="pytest")
    save_rule(seeded_db, **params, loss_rate=Decimal(entry_rate))
    late = save_rule(seeded_db, rule_type=early.rule_type, starts_on=date(2026, 11, 1), ends_on=None,
                     profit_rate=Decimal(40), loss_rate=Decimal(50), actor="pytest")
    sale = date(2026, 11, 17)
    oid = _order_with_profit(seeded_db, sell=sell, entry_date=sale, sale_date=sale)
    policy_allocations.set_allocations(seeded_db, oid, items=items)
    order = seeded_db.get(Order, oid)
    seeded_db.get(Account, order.account_id).inventory_entry_at = datetime(2026, 10, 31, 10)
    seeded_db.flush()
    return order, late.id, params


@pytest.mark.parametrize(("field", "first", "last", "entry_rate", "expected"), [
    ("allocation_rate", "20", "30", 80, {1: -32, 2: -48, None: -320}),
    ("allocation_amount", "-80", "-120", 25, {1: -120, 2: -180, None: -100}),
    ("allocation_amount", "-80", "-120", 100, {1: 0, 2: 0, None: -400}),
])
def test_historical_loss_rescales_on_entry_rule_match(seeded_db, field, first, last, entry_rate, expected):
    """历史亏损跨期切换规则二时，按原人员权重重算分润、对账及出库期工资，锁定后不变。"""
    from app.business.profit_allocation.ledger_status import confirmed_allocation_ids
    from app.business.profit_allocation.rules.save import save_rule
    from app.finance.payroll.order_locks import lock_orders
    from app.finance.payroll.reading import period_commissions

    order, late_id, params = _historical_loss(seeded_db, entry_rate, [
        {"user_id": 1, "role": "OWNER", field: first},
        {"user_id": 2, "role": "OWNER", field: last},
    ])
    oid = order.id

    def check_amounts(want):
        view = get_allocations_view(seeded_db, oid)
        assert not view["needs_adjustment"]
        assert {r["user_id"]: Decimal(r["allocation_amount"]) for r in view["items"]} == want
        assert confirmed_allocation_ids(seeded_db, [order]) == {oid}
        group = commission_reconciliation(seeded_db, order_id=oid)["order_groups"][0]
        assert group["outbound_date"] == date(2026, 11, 17)
        assert {r["user_id"]: r["profit_base"] for r in group["orders"]} == want
        payroll = period_commissions(seeded_db, "2026-11-16")
        people = {r["user_id"]: Decimal(r["profit"]) for r in payroll["items"]}
        assert (people[1], people[2]) == (want[1], want[2])

    check_amounts(expected)
    seeded_db.expire_all()
    assert order.profit_rule_id == late_id
    rows = seeded_db.scalars(select(OrderProfitAllocation).where(OrderProfitAllocation.order_id == oid)
                             .order_by(OrderProfitAllocation.id)).all()
    assert [getattr(r, field) for r in rows if r.user_id] == [Decimal(first), Decimal(last)]
    save_rule(seeded_db, **params, loss_rate=Decimal(60))
    check_amounts({1: -64, 2: -96, None: -240})
    lock_orders(seeded_db, [oid], month=date(2026, 11, 16), actor="pytest")
    save_rule(seeded_db, **params, loss_rate=Decimal(70))
    check_amounts({1: -64, 2: -96, None: -240})


def test_cross_period_loss_locks_rescaled_action_amounts(seeded_db):
    """跨期亏损按动作分配到分，直接结算工资后保留人员金额和公司尾差。"""
    from app.business.profit_allocation.rules.save import save_rule
    from app.domain.payroll import PayrollOrderLock
    from app.finance.payroll.order_locks import lock_orders

    order, _, params = _historical_loss(seeded_db, 60, [
        {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_rate": "20"},
        {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_rate": "0"},
        {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_rate": "30"},
    ], sell="599.98")
    lock_orders(seeded_db, [order.id], month=date(2026, 11, 16), actor="pytest")
    lock = seeded_db.scalar(select(PayrollOrderLock).where(PayrollOrderLock.order_id == order.id))
    assert {k: Decimal(v) for k, v in lock.snapshot["amounts"].items()} == {"1": -64, "2": Decimal("-96.01")}
    save_rule(seeded_db, **params, loss_rate=Decimal(30))
    totals = get_allocations_view(seeded_db, order.id)["totals_by_type"]
    assert {k: v["allocation_amount"] for k, v in totals.items()} == {
        "BUY": -64, "SELL": 0, "OPERATION": Decimal("-96.01"), "COMPANY": Decimal("-240.01"),
    }


def test_cross_period_loss_keeps_invalid_fixed_allocation_pending(seeded_db):
    """亏损减少导致原固定分润超额时，跨期扩大人员份额也须保留待调整状态。"""
    from app.business.profit_allocation.ledger_status import confirmed_allocation_ids
    from app.domain.trade_models.cashflow import Cashflow

    order, _, _ = _historical_loss(seeded_db, 25, [
        {"user_id": 1, "role": "OWNER", "allocation_amount": "-80"},
        {"user_id": 2, "role": "OWNER", "allocation_amount": "-120"},
    ])
    seeded_db.add(Cashflow(flow_no="test-reduced-loss", pool_id=1, occurred_on=D, direction="IN",
                           category="OTHER", amount=Decimal(280), order_id=order.id,
                           created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert get_allocations_view(seeded_db, order.id)["needs_adjustment"]
    assert confirmed_allocation_ids(seeded_db, [order]) == set()


@pytest.mark.parametrize(("field", "first", "last"), [
    ("allocation_rate", "20", "30"),
    ("allocation_amount", "-100", "-150"),
])
def test_loss_to_profit_preserves_staff_weights_across_rules(seeded_db, field, first, last):
    """规则一亏损转规则二盈利后按原权重分配利润，反复切换、改比例和工资锁定均不丢失人员份额。"""
    from app.business.profit_allocation.ledger_status import confirmed_allocation_ids
    from app.business.profit_allocation.rules.save import save_rule
    from app.business.profit_allocation.rules.matching import list_rules
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.payroll.order_locks import lock_orders
    from app.finance.payroll.reading import period_commissions

    oid = _order_with_profit(seeded_db, sell="500", sale_date=date(2026, 11, 17), entry_date=date(2026, 9, 30))
    order = seeded_db.get(Order, oid)
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": 1, "role": "OWNER", field: first},
        {"user_id": 2, "role": "OWNER", field: last},
        {"user_id": None, "role": "OWNER", "allocation_rate": "50"},
    ])

    def check(rule, expected):
        view = get_allocations_view(seeded_db, oid)
        assert view["profit_rule"].endswith(rule)
        assert not view["needs_adjustment"]
        assert {r["user_id"]: Decimal(r["allocation_amount"]) for r in view["items"]} == expected
        assert confirmed_allocation_ids(seeded_db, [order]) == {oid}
        group = commission_reconciliation(seeded_db, order_id=oid)["order_groups"][0]
        assert {r["user_id"]: r["profit_base"] for r in group["orders"]} == expected
        payroll = period_commissions(seeded_db, "2026-11-16")
        people = {r["user_id"]: Decimal(r["profit"]) for r in payroll["items"]}
        assert (people[1], people[2]) == (expected[1], expected[2])
        direction = "LOSS" if expected[None] < 0 else "PROFIT"
        assert {item["direction"] for row in payroll["items"] for item in row["orders"]} == {direction}

    def change_profit(direction, amount="1500"):
        create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction=direction, category="OTHER",
                        amount=amount, actor="pytest", order_id=oid)

    change_profit("IN", "500")
    check("02", {1: 0, 2: 0, None: 0})
    change_profit("IN", "1000")
    check("02", {1: 240, 2: 360, None: 400})
    change_profit("OUT")
    check("01", {1: -100, 2: -150, None: -250})
    change_profit("IN")
    rule = next(r for r in list_rules(seeded_db) if r.rule_type.endswith("02"))
    save_rule(seeded_db, rule_id=rule.id, rule_type=rule.rule_type, starts_on=rule.starts_on,
              ends_on=rule.ends_on, profit_rate=Decimal(30), loss_rate=rule.loss_rate, actor="pytest")
    check("02", {1: 280, 2: 420, None: 300})
    change_profit("OUT")
    check("01", {1: -100, 2: -150, None: -250})
    change_profit("IN")
    lock_orders(seeded_db, [oid], month=date(2026, 11, 16), actor="pytest")
    change_profit("OUT")
    check("02", {1: 280, 2: 420, None: 300})


@pytest.mark.parametrize(("field", "first", "last", "loss", "gain"), [
    ("allocation_rate", "55", "5", ("-229.17", "-20.83"), (275, 25)),
    ("allocation_amount", "275", "25", ("-229.17", "-20.83"), (275, 25)),
    # 未填满的 30% 已归末位，实际人员权重为 10:50。
    ("allocation_rate", "10", "20", ("-41.67", "-208.33"), (50, 250)),
])
def test_profit_to_loss_rescales_within_rule_two(seeded_db, field, first, last, loss, gain):
    """同一规则二由盈利转亏损时按分润比例分配负数尾差，恢复盈利后保留原配置。"""
    from app.finance.cashflow.writes.create import create_cashflow

    oid = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": 1, "role": "OWNER", field: first},
        {"user_id": 2, "role": "OWNER", field: last},
    ])
    for direction, expected in [
        ("OUT", {1: Decimal(loss[0]), 2: Decimal(loss[1]), None: -250}),
        ("IN", {1: gain[0], 2: gain[1], None: 200}),
    ]:
        create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction=direction, category="OTHER",
                        amount="1000", actor="pytest", order_id=oid)
        view = get_allocations_view(seeded_db, oid)
        assert not view["needs_adjustment"]
        assert {r["user_id"]: Decimal(r["allocation_amount"]) for r in view["items"]} == expected


def test_profit_and_loss_rule_periods_are_independent(seeded_client, seeded_db, headers):
    """独立修改亏损有效期、规则类型及公司分润比例，不影响同日盈利订单，断档只限制亏损。"""
    url = "/api/profit-allocation/rules"
    current = next(r for r in seeded_client.get(url, headers=headers).json() if r["rule_type"].endswith("02"))
    gain = _order_with_profit(seeded_db)
    policy_allocations.set_allocations(seeded_db, gain, items=[{"user_id": 1, "allocation_rate": "60"}])
    old = {k: v for k, v in current.items() if k != "id"}
    change = dict(rule_type="profit_allocation_rule_01", direction="LOSS", starts_on="2026-10-20",
                  ends_on="2026-10-31", expected=old)
    response = seeded_client.put(f"{url}/{current['id']}", headers=headers, json=change)
    assert response.status_code == 200, response.text
    assert response.json()["direction"] == "LOSS"
    assert seeded_client.put(f"{url}/{current['id']}", headers=headers, json=change).status_code == 409
    seeded_db.expire_all()
    loss = _order_with_profit(seeded_db, sell="500")
    assert not get_allocations_view(seeded_db, loss)["rule_configured"]
    assert get_allocations_view(seeded_db, gain)["company_rate"] == 40
    manual = _order_with_profit(seeded_db, sell="600", entry_date=date(2026, 10, 20), sale_date=date(2026, 10, 23))
    assert get_allocations_view(seeded_db, manual)["company_rate_editable"]
    payload = dict(direction="LOSS", rule_type=current["rule_type"], starts_on="2026-10-01",
                   ends_on="2026-10-19", loss_rate="60")
    assert seeded_client.post(url, headers=headers, json={**payload, "ends_on": "2026-10-20"}).status_code == 422
    response = seeded_client.post(url, headers=headers, json=payload)
    assert response.status_code == 201, response.text
    seeded_db.expire_all()
    assert get_allocations_view(seeded_db, loss)["company_rate"] == 60
    policy_allocations.set_allocations(seeded_db, loss, items=[
        {"user_id": 1, "allocation_rate": "10"}, {"user_id": 2, "allocation_rate": "30"},
    ])
    updated = seeded_client.put(f"{url}/{response.json()['id']}", headers=headers, json={**payload, "loss_rate": "20"})
    assert updated.status_code == 200, updated.text
    seeded_db.expire_all()
    view = get_allocations_view(seeded_db, loss)
    assert {r["user_id"]: Decimal(r["allocation_amount"]) for r in view["items"]} == {1: -100, 2: -300, None: -100}
    assert get_allocations_view(seeded_db, gain)["company_rate"] == 40


def test_independent_profit_rule_preserves_loss_and_locked_orders(seeded_client, seeded_db, headers):
    """盈利单独改比例后，亏损分润和已结算工资快照不受影响，盈亏切换按各自日期取值。"""
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.payroll.order_locks import lock_orders

    url = "/api/profit-allocation/rules"
    current = next(r for r in seeded_client.get(url, headers=headers).json() if r["rule_type"].endswith("02"))
    locked = _order_with_profit(seeded_db, sell="1700")
    policy_allocations.set_allocations(seeded_db, locked, items=[{"user_id": 1, "allocation_rate": "60"}])
    lock_orders(seeded_db, [locked], month=date(2026, 10, 16), actor="pytest")
    oid = _order_with_profit(seeded_db, sell="500", sale_date=date(2026, 11, 17))
    policy_allocations.set_allocations(seeded_db, oid, items=[
        {"user_id": 1, "allocation_rate": "20"}, {"user_id": 2, "allocation_rate": "30"},
    ])
    change = dict(direction="PROFIT", rule_type=current["rule_type"], starts_on="2026-11-01", profit_rate="30")
    response = seeded_client.put(f"{url}/{current['id']}", headers=headers, json=change)
    assert response.status_code == 200, response.text
    seeded_db.expire_all()
    assert get_allocations_view(seeded_db, locked)["company_rate"] == 40
    assert get_allocations_view(seeded_db, oid)["company_rate"] == 50
    create_cashflow(seeded_db, pool_id=1, occurred_on=D, direction="IN", category="OTHER",
                    amount="1500", actor="pytest", order_id=oid)
    view = get_allocations_view(seeded_db, oid)
    assert {r["user_id"]: Decimal(r["allocation_amount"]) for r in view["items"]} == {1: 280, 2: 420, None: 300}
    assert seeded_client.put(f"{url}/{response.json()['id']}", headers=headers,
                             json={**change, "starts_on": "2026-12-01"}).status_code == 422
    # 已结算盈利单保留旧编号，不能因此阻止未使用的亏损方向改成逐单规则。
    loss = dict(direction="LOSS", rule_type="profit_allocation_rule_01", starts_on="2026-10-01")
    result = seeded_client.put(f"{url}/{current['id']}", headers=headers, json=loss)
    assert result.status_code == 200, result.text
    seeded_db.expire_all()
    view = get_allocations_view(seeded_db, locked)
    assert view["profit_rule"].endswith("02") and view["company_rate"] == 40
    assert not view["company_rate_editable"]


def test_preloaded_locked_rules_skip_live_queries(seeded_db):
    """分润规则和工资快照已预载时，锁定订单不再查实时售出日、利润或入库日。"""
    from app.business.profit_allocation.rules.matching import list_rules, rules_for_orders

    oid = _order_with_profit(seeded_db, sell="800")
    order = seeded_db.get(Order, oid)
    rules = list_rules(seeded_db)
    snapshot = {"rule_type": "profit_allocation_rule_01", "profit": "500.00"}
    statements = []

    def capture(_conn, _cursor, statement, *_args):
        statements.append(statement)

    connection = seeded_db.connection()
    event.listen(connection, "before_cursor_execute", capture)
    try:
        matched = rules_for_orders(seeded_db, [order], available_rules=rules, lock_snapshots={oid: snapshot})
    finally:
        event.remove(connection, "before_cursor_execute", capture)
    assert matched[oid].id == order.profit_rule_id
    assert matched[oid].snapshot == snapshot
    assert matched[oid].rule_type == "profit_allocation_rule_01"
    assert len(statements) == 0


def test_batch_rule_matching_by_direction_and_day(seeded_db):
    """批量匹配分润不逐单遍历规则，按盈亏和日期区分边界、空档与实际命中的重叠。"""
    from app.business.profit_allocation.rules.matching import rules_for_orders
    from app.business.profit_allocation.terms import AllocationCandidate
    from app.core.errors import Validation
    from app.domain.trade_models.profit_rule import ProfitAllocationRule

    class CountedRules(list):
        visits = 0

        def __iter__(self):
            for row in super().__iter__():
                self.visits += 1
                yield row

    def rule(key, direction, start, end):
        return ProfitAllocationRule(id=key, direction=direction, starts_on=start, ends_on=end,
                                    rule_type="profit_allocation_rule_01")

    prior, later = date(2026, 10, 16), date(2026, 10, 18)
    rules = CountedRules([rule(3, "LOSS", D, None), rule(1, "BOTH", None, prior), rule(2, "PROFIT", D, D)])
    orders = [AllocationCandidate(i, f"HS{i:04}", "HS", "COMPLETED", None) for i in range(1, 101)]
    sales = dict.fromkeys(range(1, 101), D)
    sales.update({1: prior, 2: later})
    params = dict(sale_dates=sales, available_rules=rules, lock_snapshots={},
                  profits={i: Decimal("-10") for i in (3, 4, 5)}, entry_dates={3: prior, 4: D})
    result = rules_for_orders(seeded_db, orders, **params)
    assert {oid: row.id for oid, row in result.items()} == {1: 1, 3: 1, 4: 3, **dict.fromkeys(range(6, 101), 2)}
    assert rules.visits <= 4 * len(rules)

    rules.append(rule(4, "PROFIT", prior, prior))
    # 预载映射中其他订单的重叠不能影响本批。
    assert rules_for_orders(seeded_db, orders[5:], **params)[6].id == 2
    with pytest.raises(Validation, match="重叠"):
        rules_for_orders(seeded_db, orders, **params)


@pytest.mark.parametrize("mode", ["person", "action"])
def test_amount_allocation_reuses_locked_profit(seeded_db, mode):
    """普通售出按金额分润仅汇总一次流水，校验与分配共用锁单后的利润，余数计入末位。"""
    oid = _order_with_profit(seeded_db)
    if mode == "person":
        items = [{"user_id": 1, "role": "OWNER", "allocation_amount": "50"},
                 {"user_id": 2, "role": "OWNER", "allocation_amount": "0"}]
    else:
        items = [
            {"allocation_type": "BUY", "employee_ids": [1], "role": "BUYER", "allocation_amount": "50"},
            {"allocation_type": "SELL", "employee_ids": [1], "role": "SALES", "allocation_amount": "0"},
            {"allocation_type": "OPERATION", "employee_ids": [2], "role": "SERVICE", "allocation_amount": "0"},
            {"allocation_type": "COMPANY", "employee_ids": [], "role": "OWNER", "allocation_amount": "0"},
        ]
    with _profit_reads(seeded_db) as reads:
        rows = policy_allocations.set_allocations(seeded_db, oid, items=items)
    staff = [Decimal(row["allocation_amount"]) for row in rows if row["user_id"] is not None]
    assert staff == ([50, 250] if mode == "person" else [50, 0, 250])
    assert len(reads) == 1


def test_th0128_allocation_audit_lifecycle(seeded_client, seeded_db, headers):
    """提号 TH0128 利润 875 元，换人、取消、重设、规则联查与工资锁定。"""
    from app.domain.users import User
    from app.finance.payroll.order_locks import lock_orders

    oid = _order_with_profit(seeded_db, buy="9100", sell="9975", pickup=True)
    seeded_db.get(Order, oid).order_no = "TH0128"
    seeded_db.get(User, 1).display_name = "三三"
    seeded_db.get(User, 2).display_name = "周波涛"
    seeded_db.commit()
    url = f"/api/orders/{oid}/profit-allocations"

    def save(person=None, first=50):
        revision = seeded_client.get(url, headers=headers).json()["revision"]
        body = {"items": [{"user_id": 1, "allocation_rate": str(first)},
                          {"user_id": person, "allocation_rate": str(60 - first)}]} if person else {"cancel": True}
        response = seeded_client.put(url, headers=headers, json={**body, "expected_revision": revision})
        assert response.status_code == 200, response.text
        return _latest_audit(seeded_db, "order", "TH0128").after_json

    assert save(2)["share_changes"][0]["after"] == "437.50"
    assert save(2, 40)["share_changes"][0]["delta"] == "-87.50"
    swap = save(3, 40)
    assert {r["user_id"]: r["delta"] for r in swap["share_changes"]} == {
        1: "0.00", 2: "-175.00", 3: "+175.00", None: "0.00"}
    assert save()["share_changes"][0]["delta"] == "-350.00"
    assert save(2)["change_kind"] == "SET"
    rules = "/api/profit-allocation/rules"
    rule = next(r for r in seeded_client.get(rules, headers=headers).json() if r["rule_type"].endswith("02"))
    payload = {k: rule[k] for k in ("rule_type", "starts_on", "ends_on", "loss_rate")}

    def update(rate):
        response = seeded_client.put(f"{rules}/{rule['id']}", headers=headers, json={**payload, "profit_rate": rate})
        assert response.status_code == 200, response.text
        return _latest_audit(seeded_db, "profit_allocation_rule", rule["id"]).after_json

    batch = update("30")["rescale_batch"]
    assert batch and update("35")["rescale_batch"] != batch
    linked = seeded_client.get("/api/audit-logs", params={"rescale_batch": batch}, headers=headers).json()
    assert linked["total"] == 1 and linked["items"][0]["entity_id"] == "TH0128"
    after = linked["items"][0]["after"]
    assert "40.00% 调整为 30.00%" in after["cause"]
    assert {r["name"]: r["delta"] for r in after["share_changes"]} == {
        "三三": "+72.92", "周波涛": "+14.58", "公司": "-87.50"}
    lock_orders(seeded_db, [oid], month=date(2026, 10, 1), actor="pytest")
    seeded_db.commit()
    assert update("25")["rescaled_orders"] == 0
    assert get_allocations_view(seeded_db, oid)["company_rate"] == Decimal(35)
