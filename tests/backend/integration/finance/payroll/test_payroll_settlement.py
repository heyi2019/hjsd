from datetime import date
from decimal import Decimal
from uuid import uuid4
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.write import set_allocations
from app.finance.payroll.batches import calculate_batch
from app.finance.payroll.reading import period_commissions
from integration.shared.query_counts import count_selects
from integration.finance.payroll.payroll_fixtures import _confirm_group, _confirm_salary, _dated_salary_item


def test_locked_salary_remainder_is_not_blocked_by_new_prior_period_order(seeded_client, seeded_db, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    for period in ("2026-11-16", "2026-12-16"):
        item = seeded_client.post(f"/api/payroll/periods/{period}/employees/1/items",
                                  headers={**headers, "Idempotency-Key": f"late-item-{period}"},
                                  json={"project_id": project["id"], "amount": "100"})
        assert item.status_code == 201, item.text
    def pay(period, amount, key):
        return seeded_client.post(f"/api/payroll/periods/{period}/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": key},
                                  json={"pool_id": 1, "occurred_on": "2026-12-21", "amount": amount})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    assert pay("2026-11-16", "100", "late-prior").status_code == 201
    _confirm_group(seeded_client, headers, "2026-12-16", "2026-12-20")
    assert pay("2026-12-16", "50", "late-part").status_code == 201
    day = date(2026, 12, 10)
    account = create_account(seeded_db, game_account="late-prior-order", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    rest = pay("2026-12-16", "50", "late-remainder")
    assert rest.status_code == 201, rest.text


def test_later_month_cannot_lock_before_unmaterialized_previous_salary(seeded_client, seeded_db, headers):
    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-prior-month", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    added = seeded_client.post("/api/payroll/periods/2026-12-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201
    later = seeded_client.post("/api/payroll/periods/2026-12-16/employees/1/payments",
                               headers={**headers, "Idempotency-Key": "prior-month-guard"},
                               json={"pool_id": 1, "occurred_on": "2026-12-06", "amount": "100"})
    assert later.status_code == 422, later.text
    assert "统一核算" in later.json()["message"]
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    previous = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": "prior-month-pay"},
                                  json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "300"})
    assert previous.status_code == 201, previous.text


def test_zero_profit_settlement_locks_order_without_payment(seeded_client, seeded_db, headers):
    import pytest
    from app.core.errors import Validation
    day = date(2026, 12, 6)
    account = create_account(seeded_db, game_account="payroll-zero-profit", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind in ("BUY", "SELL"):
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal("1000"), occurred_on=day,
                   actor="pytest", pool_id=1)
    allocations = [{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}]
    set_allocations(seeded_db, order.id, items=allocations, actor="pytest")
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    draft = seeded_client.get("/api/payroll/periods/2026-11-16?summary_only=true", headers=headers).json()
    assert draft["summary"]["payment_due"] is True
    result = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/settle", headers=headers)
    assert result.status_code == 200, result.text
    assert Decimal(result.json()["payable"]) == 0
    assert result.json()["status"] == "SETTLED"
    assert result.json()["orders"][0]["recognized_on"] == day.isoformat()
    assert result.json() == seeded_client.get("/api/payroll/periods/2026-11-16/employees/1", headers=headers).json()
    with pytest.raises(Validation, match="锁定"):
        set_allocations(seeded_db, order.id, items=allocations, actor="pytest")


def test_negative_salary_settlement_carries_forward_without_cashflow(seeded_client, seeded_db, headers):
    from app.finance.payroll.calculation import payroll_summary
    from sqlalchemy import func, select
    from app.domain.trade_models.cashflow import Cashflow

    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "迟到扣款", "kind": "DEDUCTION"})
    assert project.status_code == 201, project.text
    added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project.json()["id"], "amount": "200.00", "note": "迟到"})
    assert added.status_code == 201, added.text
    settled = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/settle", headers=headers)
    assert settled.status_code == 200, settled.text
    assert Decimal(settled.json()["next_carry"]) == Decimal("200.00")
    assert settled.json()["status"] == "SETTLED"
    assert settled.json() == seeded_client.get("/api/payroll/periods/2026-11-16/employees/1", headers=headers).json()
    assert settled.json()["locked_at"] is not None
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    following = seeded_client.get("/api/payroll/periods/2026-12-16", headers=headers)
    assert following.status_code == 200
    employee = next(row for row in following.json()["items"] if row["user_id"] == 1)
    assert Decimal(employee["carry"]) == Decimal("200.00")
    assert Decimal(employee["next_carry"]) == Decimal("200.00")
    assert payroll_summary(following.json()["items"], date(2027, 1, 15), payday=20,
                           today=date(2027, 1, 20))["payment_due"] is True


def test_payment_posts_studio_expense_and_locks_entire_order(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.core.errors import Validation
    from app.domain.trade_models.cashflow import Cashflow
    import pytest

    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-shared-order", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    post_event(seeded_db, order.id, event_type="BUY", amount=Decimal("1000"), occurred_on=day,
               actor="pytest", pool_id=1)
    post_event(seeded_db, order.id, event_type="SELL", amount=Decimal("1500"), occurred_on=day,
               actor="pytest", pool_id=1)
    allocations = [{"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
                   {"user_id": 2, "role": "OWNER", "allocation_rate": "40"}]
    set_allocations(seeded_db, order.id, items=allocations, actor="pytest")
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    response = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments", headers={**headers, "Idempotency-Key": "payroll-test-1"},
                                  json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "70.00", "note": "私密工资备注"})
    assert response.status_code == 201, response.text
    flow = seeded_db.scalar(select(Cashflow).where(Cashflow.id == response.json()["cashflow_id"]))
    assert flow.ledger_type == "STUDIO"
    assert flow.accounting_attribute == "OPERATING_EXPENSE"
    assert flow.direction == "OUT"
    assert flow.amount == Decimal("70.00")
    assert Decimal(response.json()["remaining"]) == Decimal("30.00")
    studio = seeded_client.get("/api/cashflows/studio-summary", headers=headers).json()
    assert studio["items"] == [] and studio["count"] == studio["count_out"] == 0
    assert Decimal(studio["expense"]) == Decimal(studio["net"]) == 0
    ledger = seeded_client.get("/api/cashflows", headers=headers).json()
    studio_flow = next(item for item in ledger["items"] if item["id"] == flow.id)
    assert studio_flow["entry_source"] == "PAYROLL"
    assert studio_flow["payroll_month"] == "2026-11"
    assert studio_flow["payroll_user_id"] == 1
    from app.core.security import CurrentUser
    from app.core.tokens import build_access_token
    viewer_user = CurrentUser.build(id=5, username="viewer", roles=["VIEWER"], owner_scope="ALL", pool_ids=frozenset({1}))
    scoped_headers = {"Authorization": f"Bearer {build_access_token(viewer_user)}"}
    viewer = seeded_client.get("/api/cashflows/studio-summary", headers=scoped_headers).json()
    assert viewer["items"] == [] and viewer["count"] == 0
    viewer_ledger = seeded_client.get("/api/cashflows", headers=scoped_headers).json()
    viewer_flow = next(item for item in viewer_ledger["items"] if item["id"] == flow.id)
    assert viewer_flow["payroll_user_id"] is None and viewer_flow["payroll_month"] is None
    assert viewer_flow["note"] is None
    search = seeded_client.get("/api/cashflows", headers=scoped_headers, params={"keyword": "私密工资备注"}).json()
    assert all(item["id"] != flow.id for item in search["items"])
    auditor = CurrentUser.build(id=3, username="finance", roles=["FINANCE"], owner_scope="ALL", pool_ids=frozenset({1}))
    audit_headers = {"Authorization": f"Bearer {build_access_token(auditor)}"}
    audit = seeded_client.get("/api/audit-logs", headers=audit_headers).json()
    assert not any(item["entity_type"].startswith("payroll_") for item in audit["items"])
    assert not any(item["entity_type"] == "cashflow" and item["entity_id"] == flow.flow_no for item in audit["items"])
    salary = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    current = next(row for row in salary["items"] if row["user_id"] == 1)
    assert Decimal(current["paid"]) == Decimal("70.00")
    assert Decimal(current["remaining"]) == Decimal("30.00")
    assert current["payments"][0]["pool_id"] == 1
    assert current["status"] == "PARTIAL"
    from app.domain.enums import OrderStatus
    previous_status = order.status
    order.status = OrderStatus.ACTIVE.value
    seeded_db.flush()
    shared_view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    other = next(row for row in shared_view["items"] if row["user_id"] == 2)
    assert Decimal(other["profit"]) == Decimal("200.00")
    order.status = previous_status
    seeded_db.flush()
    replay = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                headers={**headers, "Idempotency-Key": "payroll-test-1"},
                                json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "70.00", "note": "私密工资备注"})
    assert replay.json()["cashflow_id"] == flow.id
    with pytest.raises(Validation, match="锁定"):
        set_allocations(seeded_db, order.id, items=allocations, actor="pytest")
    allocation_view = seeded_client.get(f"/api/orders/{order.id}/profit-allocations", headers=headers).json()
    assert allocation_view["allocation_allowed"] is False
    assert "锁定" in allocation_view["allocation_block_reason"]
    cancelled = seeded_client.post(f"/api/payroll/payments/{response.json()['id']}/void", headers=headers,
                                    json={"reason": "金额登记错误", "reversed_on": "2026-12-01"})
    assert cancelled.status_code == 404
    with pytest.raises(Validation, match="锁定"):
        set_allocations(seeded_db, order.id, items=allocations, actor="pytest")


def test_system_offsale_profit_excluded_from_payroll_and_order_locks(seeded_client, seeded_db, headers):
    from sqlalchemy import select

    from app.business.orders.actions.inventory_offsale_schema import InventoryOffsaleIn
    from app.business.orders.routers.inventory_offsale_router import inventory_offsale
    from app.core.security import DEV_USERS
    from app.domain.payroll import PayrollOrderLock
    from app.finance.rebates.rebate_create import create_rebate
    from app.operations.reports.profit import order_profit_detail

    day = date(2026, 11, 17)
    retired = create_order(seeded_db, order_type="DG", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest",
                           account_snapshot={"game_account": "payroll-retired"})
    create_rebate(seeded_db, pool_id=1, source_order_id=retired.id, rebate_type="SELL", amount="100",
                  collected_on=day, actor="pytest")
    payload = InventoryOffsaleIn(reason="结束代挂", occurred_on=day, unlisted_at="2026-11-17T12:00")
    inventory_offsale(retired.id, payload, seeded_db, DEV_USERS["admin"], idempotency_key=uuid4().hex)
    seeded_db.flush()
    report = order_profit_detail(seeded_db, from_date=day, to_date=day)
    assert [(row["order_id"], row["net_profit"]) for row in report["items"]] == [(retired.id, Decimal("100"))]

    # 同一员工、同一期次，只有正常售出单参与分润和工资锁定。
    sold = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest",
                        account_snapshot={"game_account": "payroll-sold"})
    for kind, amount in (("BUY", "1000"), ("SELL", "1500")):
        post_event(seeded_db, sold.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    set_allocations(seeded_db, sold.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}],
                    actor="pytest")
    url = "/api/payroll/periods/2026-11-16"
    result = seeded_client.get(url, headers=headers)
    assert result.status_code == 200, result.text
    employee = next(row for row in result.json()["items"] if row["user_id"] == 1)
    assert employee["pending_orders"] == []
    assert [item["order_id"] for item in employee["orders"]] == [sold.id]
    assert Decimal(employee["profit"]) == Decimal(employee["payable"]) == Decimal("300")
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    paid = seeded_client.post(f"{url}/employees/1/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "300"})
    assert paid.status_code == 201, paid.text
    assert Decimal(paid.json()["remaining"]) == 0
    seeded_db.flush()
    locks = select(PayrollOrderLock.order_id).where(PayrollOrderLock.order_id.in_([sold.id, retired.id]))
    assert seeded_db.scalars(locks).all() == [sold.id]


def test_previous_payroll_check_batches_periods_and_preserves_carry(seeded_db):
    """跨期发薪校验只取一次售出日，负数结转阻止跳过下一个未结算期。"""
    from datetime import datetime
    import pytest
    from app.core.errors import Validation
    from app.domain.payroll import PayrollStatement
    from app.finance.payroll.periods import commission_period
    from app.finance.payroll.settlement import _assert_earlier_statements_settled

    period = commission_period(seeded_db, "2027-03-16")
    with count_selects(seeded_db) as queries:
        _assert_earlier_statements_settled(seeded_db, 1, period)
    assert sum(sql.lower().count("order_events.occurred_on desc") * n for (sql, _), n in queries.items()) == 1
    seeded_db.add(PayrollStatement(
        month=date(2026, 11, 16), user_id=1, locked_at=datetime(2026, 12, 20),
        snapshot={"next_carry": "35.00"}, created_by="pytest", updated_by="pytest",
    ))
    seeded_db.flush()
    with pytest.raises(Validation, match="2026-12"):
        _assert_earlier_statements_settled(seeded_db, 1, period)


def test_late_confirmed_order_appears_once_after_employee_lock(seeded_client, seeded_db, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "晚到分润", "kind": "BONUS"}).json()
    root = "/api/payroll/periods/2026-12-16/employees/1"
    assert seeded_client.post(root + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"project_id": project["id"], "amount": "10"}).status_code == 201
    _confirm_group(seeded_client, headers, "2026-12-16", "2026-12-20")
    assert seeded_client.post(root + "/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"pool_id": 1, "amount": "10", "occurred_on": "2026-12-21"}).status_code == 201
    for index, day in enumerate([date(2026, 11, 19), date(2026, 12, 17)]):
        stock = create_account(seeded_db, game_account=f"late-{index}", business_mode="SELF",
                               inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                             actor="pytest", account_id=stock.id)
        for kind, amount in [("BUY", "100"), ("SELL", "150")]:
            post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                       actor="pytest", pool_id=1)
        set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    seeded_db.flush()
    assert seeded_client.get(root, headers=headers).json()["orders"] == []
    # 已核算日期的迟到配置不可再发第二笔。未覆盖部分可单独核算。
    assert seeded_client.get("/api/payroll/batches/preview", headers=headers,
                             params={"start": "2026-12-17", "end": "2026-12-17"}).status_code == 422
    _confirm_group(seeded_client, headers, "2026-11-19", "2026-11-19")
    view = seeded_client.get("/api/payroll/periods/2026-11-19/employees/1", headers=headers).json()
    assert Decimal(view["payable"]) == 30


def test_historical_payroll_carry_reaches_next_period_and_expires(seeded_client, headers):
    """历史负工资逐期结转至分润起算期，结清后不重复扣减。"""
    def add(month, kind, amount):
        project = seeded_client.post("/api/payroll/projects", headers=headers,
                                     json={"name": "项目" + month, "kind": kind}).json()
        response = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/items",
                                      headers={**headers, "Idempotency-Key": uuid4().hex},
                                      json={"project_id": project["id"], "amount": amount})
        assert response.status_code == 201, response.text

    def row(month):
        rows = seeded_client.get(f"/api/payroll/periods/{month}", headers=headers).json()["items"]
        return next(item for item in rows if item["user_id"] == 1)

    add("2026-09-16", "DEDUCTION", "80")
    add("2026-10-16", "BONUS", "30")
    add("2026-11-16", "BONUS", "100")
    for month, carry, remaining in [("2026-09-16", 0, 80), ("2026-10-16", 80, 50)]:
        assert Decimal(row(month)["carry"]) == carry
        settled = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/settle", headers=headers)
        assert settled.status_code == 200 and Decimal(settled.json()["next_carry"]) == remaining
    assert Decimal(row("2026-11-16")["payable"]) == 50
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    paid = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "50"})
    assert paid.status_code == 201, paid.text
    add("2026-12-16", "BONUS", "100")
    assert Decimal(row("2026-12-16")["payable"]) == 100


def test_historical_negative_settlement_cannot_skip_locked_payroll(seeded_client, headers):
    """历史负工资不能越过已锁工资结转，普通历史补发仍可处理。"""
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "历史扣款", "kind": "DEDUCTION"}).json()
    for period, expected in [("2026-10-16", 200), ("2026-09-16", 422)]:
        url = f"/api/payroll/periods/{period}/employees/1"
        result = seeded_client.post(url + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"project_id": project["id"], "amount": "50"})
        assert result.status_code == 201
        settled = seeded_client.post(url + "/settle", headers=headers)
        assert settled.status_code == expected, settled.text
    assert "结转" in settled.text
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert Decimal(view["items"][0]["carry"]) == 50


def test_backfill_does_not_reuse_carry_consumed_by_later_salary(seeded_client, seeded_db, headers):
    """倒序补发不重复抵扣后期已承接的负工资，锁定期分次付款仍按快照。"""
    from app.finance.overview.balances import pool_balance

    def add(month, kind, amount):
        project = seeded_client.post("/api/payroll/projects", headers=headers,
                                     json={"name": "补发" + month, "kind": kind}).json()
        response = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/items",
                                      headers={**headers, "Idempotency-Key": uuid4().hex},
                                      json={"project_id": project["id"], "amount": amount})
        assert response.status_code == 201, response.text

    def pay(month, amount):
        paid = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"pool_id": 1, "occurred_on": date.today().isoformat(), "amount": amount})
        assert paid.status_code == 201, paid.text

    add("2026-09-16", "DEDUCTION", "50")
    settled = seeded_client.post("/api/payroll/periods/2026-09-16/employees/1/settle", headers=headers)
    assert settled.status_code == 200 and Decimal(settled.json()["next_carry"]) == 50
    add("2026-11-16", "BONUS", "100")
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    pay("2026-11-16", "20")
    add("2026-10-16", "BONUS", "100")
    row, = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()["items"]
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    assert (Decimal(row["carry"]), Decimal(row["payable"])) == (0, 100)
    pay("2026-10-16", "100")
    pay("2026-11-16", "30")
    assert pool_balance(seeded_db, 1)["available"] == -150


def test_unsettled_historical_deduction_blocks_later_lock(seeded_client, seeded_db, headers):
    """历史负工资未结算时不能先锁后期，按序结算后只扣一次。"""
    from app.finance.overview.balances import pool_balance

    def add(period, kind, amount):
        project = seeded_client.post("/api/payroll/projects", headers=headers,
                                     json={"name": period + kind, "kind": kind}).json()
        result = seeded_client.post(f"/api/payroll/periods/{period}/employees/1/items",
                                    headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"project_id": project["id"], "amount": amount})
        assert result.status_code == 201, result.text

    add("2026-10-16", "DEDUCTION", "50")
    add("2026-11-16", "BONUS", "100")
    root = "/api/payroll/periods/"
    blocked = seeded_client.post(root + "2026-11-16/employees/1/settle", headers=headers)
    assert blocked.status_code == 422 and "2026-10" in blocked.text

    def pay(amount):
        return seeded_client.post(root + "2026-11-16/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"pool_id": 1, "amount": amount, "occurred_on": date.today().isoformat()})

    blocked = pay("100")
    assert blocked.status_code == 422 and "统一核算" in blocked.text
    assert pool_balance(seeded_db, 1)["available"] == 0
    assert seeded_client.post(root + "2026-10-16/employees/1/settle", headers=headers).status_code == 200
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    assert pay("50").json()["remaining"] == "0.00"
    assert pool_balance(seeded_db, 1)["available"] == -50


def test_backfilled_negative_salary_is_consumed_once(seeded_db):
    """补算负工资只抵下一次应发，历史快照、实际流水和原日净利润分别核对。"""
    from app.core.security import CurrentUser
    from app.finance.overview.balances import pool_balance
    from app.finance.payroll.disbursement import pay
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    _confirm_salary(db, "2026-12-01", date(2026, 12, 5))
    original = period_commissions(db, "2026-12-01")["items"]
    _dated_salary_item(db, "DEDUCTION", "2026-11-29", 30)
    _dated_salary_item(db, "BONUS", "2026-12-07", 80, "2026-12-06")

    def profits():
        return [(r["month"], r["net_profit"]) for r in monthly_pnl_report(db, group_by_day=True)["items"]]

    expected = profits()
    assert ("2026-11-29", 30) in expected
    balance = pool_balance(db, 1)["available"]
    assert Decimal(_confirm_salary(db, "2026-11-16", date(2026, 11, 30))["total"]) == 0
    assert period_commissions(db, "2026-12-01")["items"] == original
    assert Decimal(period_commissions(db, "2026-12-06")["items"][0]["carry"]) == 30
    assert Decimal(_confirm_salary(db, "2026-12-06", date(2026, 12, 15))["total"]) == 50
    assert period_commissions(db, "2026-12-16")["items"] == []
    assert pool_balance(db, 1)["available"] == balance
    for amount in (20, 30):
        pay(db, month="2026-12-06", user_id=1, pool_id=1, occurred_on=date(2026, 12, 18),
            amount=Decimal(amount), actor="pytest", user=CurrentUser.build(id=1, username="admin", roles=["ADMIN"]), note=None)
    assert pool_balance(db, 1)["available"] == balance - 50
    assert profits() == expected


def test_multiple_backfills_merge_with_remaining_salary_debt(seeded_db):
    """多笔补算和已有欠款合并，当期工资不足时只结转剩余金额。"""
    db = seeded_db
    _dated_salary_item(db, "DEDUCTION", "2026-12-03", 10)
    _confirm_salary(db, "2026-12-01", date(2026, 12, 5))
    for day, amount, start, end in [("2026-11-28", 30, "2026-11-16", date(2026, 11, 30)),
                                    ("2026-10-20", 20, "2026-10-16", date(2026, 11, 15))]:
        _dated_salary_item(db, "DEDUCTION", day, amount, start)
        _confirm_salary(db, start, end)
    _dated_salary_item(db, "BONUS", "2026-12-07", 40, "2026-12-06")
    row, = _confirm_salary(db, "2026-12-06", date(2026, 12, 15))["items"]
    assert (Decimal(row["carry"]), Decimal(row["next_carry"])) == (60, 20)
    _dated_salary_item(db, "BONUS", "2026-12-19", 100, "2026-12-16")
    assert Decimal(_confirm_salary(db, "2026-12-16", date(2026, 12, 31))["total"]) == 80


def test_empty_salary_cannot_reserve_dates_but_balanced_items_can_settle(seeded_client, seeded_db, headers):
    """删光项目后拒绝空单占期，补登等额奖扣仍可按真实零工资结算。"""
    month = "2026-11-16"
    endpoint = f"/api/payroll/periods/{month}/employees/1/settle"
    item = _dated_salary_item(seeded_db, "BONUS", "2026-11-20", 100)
    assert seeded_client.delete(f"/api/payroll/items/{item.id}", headers=headers).status_code == 204
    empty = seeded_client.post(endpoint, headers=headers)
    assert empty.status_code == 422
    assert empty.json()["message"] == "没有可结算的工资"
    assert seeded_client.get("/api/payroll/batches", headers=headers).json() == []

    _dated_salary_item(seeded_db, "BONUS", "2026-11-21", 100)
    _dated_salary_item(seeded_db, "DEDUCTION", "2026-11-22", 100)
    settled = seeded_client.post(endpoint, headers=headers)
    assert settled.status_code == 200, settled.text
    assert settled.json()["status"] == "SETTLED"
    assert Decimal(settled.json()["payable"]) == 0
    assert len(settled.json()["items"]) == 2


def test_empty_other_employee_draft_allows_single_settlement(seeded_client, seeded_db, headers):
    """同月其他员工的真实零工资仍须统一核算，删光项目后的空单不再阻塞单人结算。"""
    from app.finance.payroll.items import add_item

    bonus = _dated_salary_item(seeded_db, "BONUS", "2026-11-20", 100)
    deduction = _dated_salary_item(seeded_db, "DEDUCTION", "2026-11-21", 100)
    add_item(seeded_db, month="2026-11-16", user_id=2, project_id=deduction.project_id,
             amount=Decimal("30"), recognized_on=date(2026, 11, 22), actor="pytest", note=None)
    endpoint = "/api/payroll/periods/2026-11-16/employees/2/settle"
    blocked = seeded_client.post(endpoint, headers=headers)
    assert blocked.status_code == 422 and "统一核算" in blocked.json()["message"]
    for item in (bonus, deduction):
        assert seeded_client.delete(f"/api/payroll/items/{item.id}", headers=headers).status_code == 204
    settled = seeded_client.post(endpoint, headers=headers)
    assert settled.status_code == 200, settled.text
    assert Decimal(settled.json()["next_carry"]) == 30


def test_empty_previous_draft_allows_later_single_settlement(seeded_client, seeded_db, headers):
    """往期真实项目阻断后期结算，末项删除后不再要求先结算空单。"""
    from app.domain.payroll import PayrollPeriodPolicy

    for start, day in [(date.min, 16), (date(2027, 1, 1), 1)]:
        seeded_db.add(PayrollPeriodPolicy(effective_from=start, start_day=day, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    bonus = _dated_salary_item(seeded_db, "BONUS", "2026-11-20", 100)
    _dated_salary_item(seeded_db, "DEDUCTION", "2026-12-20", 30, month="2026-12-16")
    endpoint = "/api/payroll/periods/2026-12-16/employees/1/settle"
    blocked = seeded_client.post(endpoint, headers=headers)
    assert blocked.status_code == 422 and "未结算的往期工资" in blocked.json()["message"]
    assert seeded_client.delete(f"/api/payroll/items/{bonus.id}", headers=headers).status_code == 204
    settled = seeded_client.post(endpoint, headers=headers)
    assert settled.status_code == 200, settled.text
    assert Decimal(settled.json()["next_carry"]) == 30


def test_open_salary_gap_nets_across_months_without_moving_profit(seeded_db):
    """连续空档内跨月奖扣合计为正，允许先算后期，补算不改变每日净利润。"""
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    db = seeded_db
    _dated_salary_item(db, "DEDUCTION", "2026-12-14", 30)
    _dated_salary_item(db, "BONUS", "2026-12-16", 50, "2026-12-16")
    _dated_salary_item(db, "BONUS", "2026-12-22", 100, "2026-12-16")

    def profits():
        return {row["month"]: row["net_profit"] for row in monthly_pnl_report(db, group_by_day=True)["items"]}

    expected = profits()
    assert [expected[f"2026-12-{day}"] for day in (14, 16, 22)] == [30, -50, -100]
    assert Decimal(_confirm_salary(db, "2026-12-21", date(2026, 12, 25))["total"]) == 100
    assert Decimal(_confirm_salary(db, "2026-12-14", date(2026, 12, 20))["total"]) == 20
    assert profits() == expected


def test_open_salary_gap_excludes_other_employees_and_closed_days(seeded_db):
    """他人奖金和已核算段之后的奖金都不能冲抵前段负工资。"""
    import pytest
    from app.core.errors import Validation
    from app.finance.payroll.items import add_item

    db = seeded_db
    middle = _dated_salary_item(db, "BONUS", "2026-12-15", 10)
    _confirm_salary(db, "2026-12-15", date(2026, 12, 15))
    _dated_salary_item(db, "DEDUCTION", "2026-12-14", 30)
    add_item(db, month="2026-11-16", user_id=2, project_id=middle.project_id, amount=Decimal(50),
             recognized_on=date(2026, 12, 14), note=None, actor="pytest")
    _dated_salary_item(db, "BONUS", "2026-12-16", 50, "2026-12-16")
    _dated_salary_item(db, "BONUS", "2026-12-22", 100, "2026-12-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 12, 21), date(2026, 12, 25))
