"""PAYROLL-02 工资汇总与分润读取。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4
from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.write import set_allocations
from app.finance.payroll.reading import period_commissions
from integration.shared.query_counts import count_selects
from integration.finance.payroll.payroll_fixtures import _confirm_group


def test_previous_payroll_period_reads_one_calendar_across_policy_change(seeded_db):
    """跨配置变更查询上期复用工资日历，无法组成完整期次时返回日期校验提示。"""
    import pytest
    from sqlalchemy import select
    from app.core.errors import Validation
    from app.domain.payroll import PayrollPeriodPolicy
    from app.finance.payroll.router import get_payroll_period

    for effective, day in [(date.min, 16), (date(2027, 1, 16), 1)]:
        seeded_db.add(PayrollPeriodPolicy(effective_from=effective, start_day=day,
                                          created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        previous = get_payroll_period(date(2027, 2, 10), previous=True, db=seeded_db)
    assert get_payroll_period(date(2026, 12, 6), db=seeded_db) == {"start": "2026-11-16", "end": "2026-12-15"}
    assert previous == {"start": "2027-01-16", "end": "2027-01-31"}
    assert sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql) == 1
    from app.core.security import CurrentUser, PERM_PAYROLL_READ
    viewer = CurrentUser(id=1, username="employee", permissions=frozenset({PERM_PAYROLL_READ}))
    with count_selects(seeded_db) as queries:
        entry = get_payroll_period(date(2027, 2, 10), previous=True, include_resources=True, db=seeded_db, _user=viewer)
    assert entry["salary"]["period_start"] == previous["start"]
    assert entry["salary"]["period_end"] == previous["end"]
    assert all(row["user_id"] == viewer.id for row in entry["salary"]["items"])
    assert sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql) == 1
    assert sum(n for (sql, _), n in queries.items() if "pg_advisory_xact_lock_shared" in sql) == 1
    for day in (date.min, date.max):
        with pytest.raises(Validation, match="日期范围"):
            get_payroll_period(day, db=seeded_db)
    assert get_payroll_period(date(9999, 11, 30), db=seeded_db)["end"] == "9999-11-30"
    baseline = seeded_db.scalar(select(PayrollPeriodPolicy).where(PayrollPeriodPolicy.effective_from == date.min))
    change = seeded_db.scalar(select(PayrollPeriodPolicy).where(PayrollPeriodPolicy.effective_from == date(2027, 1, 16)))
    change.effective_from = date(2027, 1, 1)
    seeded_db.flush()
    assert get_payroll_period(date(2027, 1, 1), previous=True, db=seeded_db) == {"start": "2026-12-16", "end": "2026-12-31"}
    assert get_payroll_period(date(2027, 1, 16), db=seeded_db) == {"start": "2027-01-01", "end": "2027-01-31"}
    baseline.start_day = 1
    seeded_db.flush()
    with pytest.raises(Validation, match="日期范围"):
        get_payroll_period(date.min, previous=True, db=seeded_db)


def test_payroll_summary_totals_active_payments_without_loading_vouchers(seeded_client, seeded_db, headers):
    """摘要按工资单汇总有效实发，作废凭证留在明细，版本与完整工资一致。"""
    from app.core.security import CurrentUser, PERM_PAYROLL_READ
    from app.core.time import now_second
    from app.domain.payroll import PayrollPayment
    from app.finance.payroll.reading import payroll_overview

    period = "2026-11-16"
    root = f"/api/payroll/periods/{period}/employees/1"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "奖金", "kind": "BONUS"})
    added = seeded_client.post(root + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={"project_id": project.json()["id"], "amount": "100"})
    assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    for amount in ("30.01", "20.02", "10.00"):
        paid = seeded_client.post(root + "/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"expected_revision": seeded_client.get(root, headers=headers).json()["revision"],
                                        "pool_id": 1, "occurred_on": "2026-12-16", "amount": amount})
        assert paid.status_code == 201, paid.text
    seeded_db.get(PayrollPayment, paid.json()["id"]).voided_at = now_second()
    seeded_db.flush()
    full = payroll_overview(seeded_db, period)
    with count_selects(seeded_db) as queries:
        summary = payroll_overview(seeded_db, period, summary_only=True)
    row, = summary["items"]
    detail, = full["items"]
    assert len(detail["payments"]) == 3 and "payments" not in row
    assert (row["paid"], row["remaining"], row["status"]) == ("50.03", "49.97", "PARTIAL")
    assert row["revision"] == detail["revision"] and summary["summary"] == full["summary"]
    reads = [sql for sql, _ in queries if "payroll_payments" in sql]
    assert len(reads) == 1 and "GROUP BY payroll_payments.statement_id" in reads[0]
    viewer = CurrentUser(id=1, username="employee", permissions=frozenset({PERM_PAYROLL_READ}))
    with count_selects(seeded_db) as personal_queries:
        personal, = payroll_overview(seeded_db, period, viewer=viewer)["items"]
    assert not any("order_events" in sql for sql, _ in personal_queries)
    assert sum(n for (sql, _), n in personal_queries.items() if "FROM payroll_payments" in sql) == 1
    assert personal["payments"] == [] and personal["paid"] == "50.03"
    assert personal["revision"] == row["revision"]


def test_single_payroll_period_skips_unrelated_earlier_drafts(seeded_db):
    """无人上期锁薪时，旧草稿不可能顺延至本期，保留跨期校验的完整查询。"""
    from datetime import datetime
    from app.domain.payroll import PayrollStatement
    from app.finance.payroll.commission_orders import shares_by_period

    day = date(2026, 11, 17)
    order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "150")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    seeded_db.flush()
    with count_selects(seeded_db) as queries:
        view = period_commissions(seeded_db, "2027-01-16")
    assert view["items"] == [] and view["unidentified_pending_orders"] == []
    prior = date(2026, 11, 16)
    with count_selects(seeded_db) as history_queries:
        periods = shares_by_period(seeded_db, [prior, date(2026, 12, 16)], date(2027, 1, 16))
    assert [issue["order_id"] for issue in periods[prior].unidentified] == [order.id]
    assert any("GROUP BY cashflow.order_id" in sql for sql, _ in history_queries)
    assert not any("GROUP BY cashflow.order_id" in sql for sql, _ in queries)

    # 同一旧单若有参与人上期才锁薪，确认分润后必须整单顺延，不能遗漏另一人。
    set_allocations(seeded_db, order.id, items=[
        {"user_id": 7, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": 8, "role": "OWNER", "allocation_rate": "40"},
    ], actor="pytest")
    for uid, month in [(7, prior), (8, date(2026, 12, 16))]:
        seeded_db.add(PayrollStatement(month=month, user_id=uid, locked_at=datetime(2027, 1, 17),
                                       snapshot={"next_carry": "0.00"}, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    current = date(2027, 1, 16)
    starts = [prior, date(2026, 12, 16), current]
    full = shares_by_period(seeded_db, starts, date(2027, 2, 16))
    single = shares_by_period(seeded_db, starts, date(2027, 2, 16), last_only=True)
    assert single == {current: full[current]}
    assert single[current].amounts == {7: Decimal("10.00"), 8: Decimal("20.00")}
    assert single[current].details[7][0]["deferred_from"] == "2026-11-16"


def test_period_commissions_batches_eligibility_and_pending_people(seeded_db):
    day = date(2026, 11, 17)
    ids = []
    counts = []
    for i in range(4):
        account = create_account(seeded_db, game_account=f"payroll-batch-{i}", business_mode="SELF",
                                 inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [i + 2]}, trade_date=day,
                             actor="pytest", account_id=account.id)
        for kind, amount in [("BUY", "100"), ("SELL", "150")]:
            post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                       actor=f"seeduser{i + 2}", pool_id=1, operator_user_ids=[i + 2])
        ids.append(order.id)
        if i in (0, 3):
            with count_selects(seeded_db) as queries:
                result = period_commissions(seeded_db, "2026-11-16")
            assert [row["order_id"] for row in result["unidentified_pending_orders"]] == ids
            pending = {row["user_id"]: [item["order_id"] for item in row["pending_orders"]]
                       for row in result["items"]}
            assert pending == {uid: [order_id] for uid, order_id in enumerate(ids, start=2)}
            counts.append(queries.total())
    assert counts[0] > 0
    assert counts[1] <= counts[0]
    assert queries.total() == len(queries)


def test_payroll_reads_sale_and_lock_once_for_mixed_commissions(seeded_db):
    """已锁定分润按发薪快照，未锁定按当前利润，售出日和工资锁只读一次。"""
    from sqlalchemy import event
    from app.domain.payroll import PayrollOrderLock
    from app.domain.trade_models.cashflow import OrderProfitAllocation
    from app.domain.trade_models.order import Order
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.payroll.order_locks import lock_orders

    start = date(2026, 11, 16)
    ids = []
    for i in range(2):
        order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=start, actor="pytest")
        for kind, amount in [("BUY", "100"), ("SELL", "150")]:
            post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=start, actor="pytest")
        set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
        ids.append(order.id)
    lock_orders(seeded_db, ids[:1], month=start, actor="pytest")
    for oid in ids:
        create_cashflow(seeded_db, pool_id=1, order_id=oid, occurred_on=date(2026, 12, 18),
                        direction="IN", category="OTHER", amount=Decimal("10"), actor="pytest")
    seeded_db.flush()
    seeded_db.expunge_all()
    loaded = set()

    def track(_session, instance):
        if isinstance(instance, (Order, OrderProfitAllocation, PayrollOrderLock)):
            loaded.add(type(instance).__name__)

    event.listen(seeded_db, "loaded_as_persistent", track)
    try:
        with count_selects(seeded_db) as queries:
            view = period_commissions(seeded_db, start.isoformat())
    finally:
        event.remove(seeded_db, "loaded_as_persistent", track)
    employee, = view["items"]
    assert employee["order_ids"] == ids
    assert [row["amount"] for row in employee["orders"]] == ["30.00", "36.00"]
    assert employee["payable"] == "66.00"
    from app.operations.reports.daily_pnl import daily_pnl_report
    from app.operations.reports.profit import order_profit_detail
    from app.operations.reports.monthly_details import monthly_details

    rows = order_profit_detail(seeded_db, from_date=start, to_date=start)["items"]
    assert {r["order_id"]: r["order_net_profit"] for r in rows} == {ids[0]: Decimal("30"), ids[1]: Decimal("24")}
    assert sum(r["personnel_cost"] for r in rows) == Decimal("66")
    daily = daily_pnl_report(seeded_db, from_date=start, to_date=start, user=None)["items"][0]
    assert daily["order_net_profit"] == daily["net_profit"] == Decimal("54")
    assert daily["studio_net"] == 0 and daily["operating_profit"] == 120
    details = monthly_details(seeded_db, "recognized_expense", start, start, None)
    assert sum(r["amount"] for r in details if r["source"] == "人员分润") == 66
    assert sum(r["amount"] for r in details) == 266
    assert sum(sql.lower().count("order_events.occurred_on desc") * n for (sql, _), n in queries.items()) == 1
    assert sum(n for (sql, _), n in queries.items() if "DISTINCT ON (order_events.order_id)" in sql) == 1
    assert sum(n for (sql, _), n in queries.items() if "payroll_order_locks" in sql) == 1
    assert not loaded

    from app.finance.cashflow.writes.create import create_cashflow
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.operations.reports.investment import investment_report

    create_cashflow(seeded_db, pool_id=1, occurred_on=start, direction="OUT", ledger_type="STUDIO",
                    accounting_attribute="OPERATING_EXPENSE", category="RENT", amount="20", actor="pytest")
    params = dict(from_date=start, to_date=start, user=None)
    for result in (daily_pnl_report(seeded_db, **params)["items"][0], monthly_pnl_report(seeded_db, **params)["total"]):
        assert result["studio_net"] == 20 and result["order_net_profit"] == 54
        assert result["operating_profit"] == 100 and result["net_profit"] == 34
        assert result["recognized_income"] - result["recognized_expense"] == 34
    investment = investment_report(seeded_db, **params)["total"]
    assert investment["operating_profit"] == 100 and investment["net_profit"] == 34


def test_lock_orders_skips_settled_orders_before_recalculating_shares(seeded_db):
    """同单多人先后发薪时只计算新增锁单，既有工资快照不随补录流水变化。"""
    from sqlalchemy import select
    from app.domain.payroll import PayrollOrderLock
    from app.finance.cashflow.writes.create import create_cashflow
    from app.finance.payroll.order_locks import lock_orders

    start = date(2026, 11, 16)
    order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=start, actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="BUY", amount=Decimal("50"), occurred_on=start, actor="pytest")
    post_event(seeded_db, order.id, pool_id=1, event_type="SELL", amount=Decimal("150"), occurred_on=start, actor="pytest")
    set_allocations(seeded_db, order.id, items=[
        {"user_id": 7, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": 8, "role": "OWNER", "allocation_rate": "40"},
    ], actor="pytest")
    with count_selects(seeded_db) as first:
        lock_orders(seeded_db, [order.id], month=start, actor="pytest")
    create_cashflow(seeded_db, pool_id=1, order_id=order.id, occurred_on=start,
                    direction="IN", category="OTHER", amount=Decimal("10"), actor="pytest")
    with count_selects(seeded_db) as repeated:
        lock_orders(seeded_db, [order.id], month=start, actor="pytest")
    snapshot, = seeded_db.scalars(select(PayrollOrderLock.snapshot).where(PayrollOrderLock.order_id == order.id))
    assert snapshot["amounts"] == {"7": "20.00", "8": "40.00"}
    assert sum(n for (sql, _), n in first.items() if "payroll_order_locks" in sql) == 1
    assert any("FOR UPDATE" in sql for sql, _ in repeated)
    assert not any("order_events" in sql or "cashflow" in sql or "order_profit_allocations" in sql
                   for sql, _ in repeated)


def test_payroll_carry_reads_only_latest_locked_amount_per_employee(seeded_db):
    """结转跳过草稿，最近一期结清后不恢复旧欠款，不加载往期工资明细。"""
    from datetime import datetime
    from sqlalchemy import event
    from app.domain.payroll import PayrollStatement

    for user_id, month, carry in ((1, 10, "90"), (1, 11, "20"), (1, 12, None),
                                  (2, 10, "45"), (2, 11, "0")):
        seeded_db.add(PayrollStatement(
            month=date(2026, month, 16), user_id=user_id,
            locked_at=datetime(2026, month, 17) if carry is not None else None,
            snapshot={"next_carry": carry} if carry is not None else None,
            created_by="pytest", updated_by="pytest",
        ))
    seeded_db.flush()
    seeded_db.expunge_all()
    loaded = []

    def track(_session, instance):
        if isinstance(instance, PayrollStatement):
            loaded.append(instance.month)

    event.listen(seeded_db, "loaded_as_persistent", track)
    try:
        row, = period_commissions(seeded_db, "2027-01-16")["items"]
    finally:
        event.remove(seeded_db, "loaded_as_persistent", track)
    assert (row["user_id"], Decimal(row["carry"]), Decimal(row["next_carry"])) == (1, 20, 20)
    assert not loaded


def test_payroll_summary_and_employee_detail_keep_the_full_period_values(seeded_client, headers):
    url = "/api/payroll/periods/2026-11-16"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "专项奖金", "kind": "BONUS"})
    assert project.status_code == 201, project.text
    added = seeded_client.post(url + "/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project.json()["id"], "amount": "120.00", "note": "专项核对"})
    assert added.status_code == 201, added.text
    original = seeded_client.get(url, headers=headers).json()
    summary_response = seeded_client.get(url, params={"summary_only": True}, headers=headers)
    assert summary_response.status_code == 200, summary_response.text
    summary = summary_response.json()
    assert summary["summary"] == original["summary"]
    employee = next(item for item in summary["items"] if item["user_id"] == 1)
    assert employee["detail_required"] and "items" not in employee and "orders" not in employee
    detail = seeded_client.get(url + "/employees/1", headers=headers)
    assert detail.status_code == 200, detail.text
    assert detail.json() == next(item for item in original["items"] if item["user_id"] == 1)


def test_payroll_entry_reads_payday_and_projects_together(seeded_db):
    """工资首访一次读取发薪日与全部项目，空项目和未设发薪日互不影响。"""
    from app.core.security import DEV_USERS
    from app.domain.payroll import PayrollProject, PayrollSettings
    from app.finance.payroll.router import get_payroll_period, list_projects

    user = DEV_USERS["admin"]
    def read():
        with count_selects(seeded_db) as queries:
            result = get_payroll_period(on=date(2026, 12, 20), include_resources=True, db=seeded_db, _user=user)
        config = [sql for sql, _ in queries if "payroll_settings" in sql or "payroll_projects" in sql]
        assert len(config) == 1 and "payroll_settings" in config[0] and "payroll_projects" in config[0]
        assert result["projects"] == list_projects(seeded_db, user)
        return result

    assert read()["salary"]["summary"]["payday"] is None
    seeded_db.add(PayrollSettings(id=1, payday=18, created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    empty = read()
    assert empty["projects"] == [] and empty["salary"]["summary"]["payday"] == 18
    for name, active in [("在用", True), ("停用", False)]:
        seeded_db.add(PayrollProject(name=name, active=active, kind="BONUS", created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    assert [item["active"] for item in read()["projects"]] == [True, False]


def test_payroll_period_uses_configured_dates_not_calendar_month(seeded_client, seeded_db, headers):
    order_ids = []
    for day, name in [(date(2026, 11, 16), "start"), (date(2026, 12, 15), "end"),
                      (date(2026, 12, 16), "next")]:
        account = create_account(seeded_db, game_account=f"payroll-period-{name}", business_mode="SELF",
                                 inventory_type="RECOVERY", actor="pytest")
        order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                             actor="pytest", account_id=account.id)
        order_ids.append(order.id)
        for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
            post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                       actor="pytest", pool_id=1)
        set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    result = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers)
    assert result.status_code == 200, result.text
    assert result.json()["period_start"] == "2026-11-16" and result.json()["period_end"] == "2026-12-15"
    params = {"on": "2026-12-16", "previous": True}
    period = seeded_client.get("/api/payroll/period", params=params, headers=headers).json()
    assert period == {"start": "2026-11-16", "end": "2026-12-15"}
    entry = seeded_client.get("/api/payroll/period", params={**params, "include_resources": True}, headers=headers).json()
    assert entry["salary"] == seeded_client.get("/api/payroll/periods/2026-11-16?summary_only=true", headers=headers).json()
    assert entry["projects"] == seeded_client.get("/api/payroll/projects", headers=headers).json()
    employee = next(row for row in result.json()["items"] if row["user_id"] == 1)
    assert Decimal(employee["profit"]) == 600
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    paid = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": "payroll-period-first"},
                              json={"expected_revision": seeded_client.get('/api/payroll/periods/2026-11-16/employees/1', headers=headers).json()["revision"],
                                    "pool_id": 1, "occurred_on": "2026-12-21", "amount": "600"})
    assert paid.status_code == 201, paid.text
    locked = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    employee = next(row for row in locked["items"] if row["user_id"] == 1)
    assert employee["locked_at"] and employee["status"] == "PAID"
    next_period = seeded_client.get("/api/payroll/periods/2026-12-16", headers=headers).json()
    assert Decimal(next(row for row in next_period["items"] if row["user_id"] == 1)["profit"]) == 300
    from app.finance.cashflow.writes.create import create_cashflow
    create_cashflow(seeded_db, pool_id=1, occurred_on=date(2026, 12, 22), direction="IN",
                    category="OTHER", amount=Decimal("100"), order_id=order_ids[0], actor="pytest")
    next_period = seeded_client.get("/api/payroll/periods/2026-12-16", headers=headers).json()
    employee = next(row for row in next_period["items"] if row["user_id"] == 1)
    assert Decimal(employee["payable"]) == 300


def test_first_period_carry_uses_start_date_even_when_period_starts_in_october(seeded_client, seeded_db, headers):
    from app.domain.payroll import PayrollPeriodPolicy

    seeded_db.add(PayrollPeriodPolicy(effective_from=date(1, 1, 1), start_day=25,
                                      created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "扣款", "kind": "DEDUCTION"}).json()
    item = seeded_client.post("/api/payroll/periods/2026-10-25/employees/1/items",
                              headers={**headers, "Idempotency-Key": "first-period-deduction"},
                              json={"project_id": project["id"], "amount": "50"})
    assert item.status_code == 201, item.text
    _confirm_group(seeded_client, headers, "2026-10-25", "2026-11-24")
    next_period = seeded_client.get("/api/payroll/periods/2026-11-25", headers=headers).json()
    employee = next(row for row in next_period["items"] if row["user_id"] == 1)
    assert Decimal(employee["carry"]) == 50


def test_new_payroll_cannot_be_created_via_legacy_calendar_month_after_periods_enabled(seeded_client, seeded_db, headers):
    from app.domain.payroll import PayrollPeriodPolicy
    seeded_db.add(PayrollPeriodPolicy(effective_from=date(1, 1, 1), start_day=16,
                                      created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "奖金", "kind": "BONUS"}).json()
    result = seeded_client.post("/api/payroll/months/2026-11/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                json={"project_id": project["id"], "amount": "100"})
    assert result.status_code == 404


def test_rule_one_uses_per_order_company_rate(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.profit_rule import ProfitAllocationRule
    rule1 = seeded_db.scalar(select(ProfitAllocationRule).where(ProfitAllocationRule.rule_type == "profit_allocation_rule_01"))
    rule2 = seeded_db.scalar(select(ProfitAllocationRule).where(ProfitAllocationRule.rule_type == "profit_allocation_rule_02"))
    rule1.ends_on = date(2026, 11, 30)
    rule2.starts_on = date(2026, 12, 1)
    seeded_db.flush()
    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-rule-one", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "70"},
                                               {"user_id": None, "role": "OWNER", "allocation_rate": "30"}], actor="pytest")
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert Decimal(employee["profit"]) == Decimal("350.00")
    assert employee["orders"][0]["rule"] == "profit_allocation_rule_01"


def test_payroll_read_jit_is_transaction_local(v1_engine):
    """工资期间读取仅对当前事务关闭编译，回滚后连接沿用原设置。"""
    from sqlalchemy.orm import Session
    from app.core.security import CurrentUser
    from app.finance.payroll.router import get_payroll_month

    with v1_engine.connect() as connection:
        original = connection.exec_driver_sql("SHOW jit").scalar_one()
        connection.rollback()
        with Session(connection) as db:
            user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
            get_payroll_month("2026-11-16", summary_only=True, db=db, _user=user)
            assert connection.exec_driver_sql("SHOW jit").scalar_one() == "off"
            db.rollback()
        assert connection.exec_driver_sql("SHOW jit").scalar_one() == original
