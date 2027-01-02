"""PAYROLL-02 工资月度核算与敏感工资信息的接口契约。"""
from datetime import date
from decimal import Decimal
from uuid import uuid4

import pytest

from app.business.inventory.account_create import create_account
from app.business.orders.creation.create import create_order
from app.business.orders.event_processing.events import post_event
from app.business.profit_allocation.write import set_allocations
from app.finance.payroll.batches import calculate_batch
from app.finance.payroll.reading import period_commissions
from integration.shared.query_counts import count_selects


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
                                  json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": amount})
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
    assert len(reads) == 1 and "JOIN cashflow" not in reads[0]
    viewer = CurrentUser(id=1, username="employee", permissions=frozenset({PERM_PAYROLL_READ}))
    with count_selects(seeded_db) as personal_queries:
        personal, = payroll_overview(seeded_db, period, viewer=viewer)["items"]
    assert not any("JOIN cashflow" in sql or "order_events" in sql for sql, _ in personal_queries)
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
                              json={"pool_id": 1, "occurred_on": "2026-12-21", "amount": "600"})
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
    settled = seeded_client.post("/api/payroll/periods/2026-10-25/employees/1/settle", headers=headers)
    assert settled.status_code == 200, settled.text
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


def test_previous_salary_can_be_manually_recorded_after_newer_month(seeded_client, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    for month, amount in [("2026-11-16", "100"), ("2026-09-16", "200")]:
        added = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
        _confirm_group(seeded_client, headers, month, "2026-12-15" if month == "2026-11-16" else "2026-10-15")
        paid = seeded_client.post(f"/api/payroll/periods/{month}/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": f"historic-{month}"},
                                  json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": amount})
        assert paid.status_code == 201, paid.text


def test_historical_period_salary_is_manual_and_posts_account_expense(seeded_client, seeded_db, headers):
    from app.domain.trade_models.cashflow import Cashflow
    from sqlalchemy import func, select
    day = date(2026, 9, 20)
    account = create_account(seeded_db, game_account="payroll-historical-period", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "70"},
                                               {"user_id": None, "role": "OWNER", "allocation_rate": "30"}], actor="pytest")
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "历史工资", "kind": "BONUS"}).json()
    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    item = seeded_client.post("/api/payroll/periods/2026-09-16/employees/1/items",
                              headers={**headers, "Idempotency-Key": "historical-period-item"},
                              json={"project_id": project["id"], "amount": "100"})
    assert item.status_code == 201, item.text
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    view = seeded_client.get("/api/payroll/periods/2026-09-16", headers=headers).json()
    assert view["summary"]["is_historical"] is True
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert Decimal(employee["profit"]) == 0 and Decimal(employee["payable"]) == 100
    _confirm_group(seeded_client, headers, "2026-09-16", "2026-10-15")
    paid = seeded_client.post("/api/payroll/periods/2026-09-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": "historical-period-payment"},
                              json={"pool_id": 1, "occurred_on": "2026-10-16", "amount": "100"})
    assert paid.status_code == 201, paid.text
    flow = seeded_db.get(Cashflow, paid.json()["cashflow_id"])
    assert flow.pool_id == 1 and flow.direction == "OUT" and Decimal(flow.amount) == 100

    from app.core.security import CurrentUser
    from app.settings.auth.session import get_current_user
    scope = {"finance.read", "payroll.read"}
    viewer = CurrentUser(id=9300, username="personal", roles=(), permissions=frozenset(scope), owner_scope="ALL")
    url = "/api/payroll/periods/2026-09-16"
    overrides = seeded_client.app.dependency_overrides
    overrides[get_current_user] = lambda: viewer
    try:
        assert seeded_client.get(url).json()["items"] == []
        assert seeded_client.get(url + "/employees/1").status_code == 404
        from dataclasses import replace
        viewer = replace(viewer, permissions=frozenset(scope | {"payroll.read.all"}))
        other = seeded_client.get(url + "/employees/1").json()
        assert other["payments"] == [] and Decimal(other["paid"]) == 100
        viewer = replace(viewer, pool_ids=frozenset({1}))
        assert seeded_client.get(url + "/employees/1").json()["payments"][0]["pool_id"] == 1
    finally:
        overrides.pop(get_current_user)


def test_salary_deduction_posts_income_and_payment_flows_cannot_be_voided(seeded_client, seeded_db, headers, monkeypatch, tmp_path):
    from app.domain.trade_models.form_config import OrderFormField
    monkeypatch.setattr("app.settings.attachments.files._storage_root", lambda: tmp_path)
    seeded_db.add(OrderFormField(order_type_code="FUNDPAYROLL", field_key="proof_images", label="发放凭证",
                                 field_type="TEXT", section="FINANCE", required=True, is_custom=False))
    seeded_db.commit()
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    for name, kind, amount in [("工资", "BONUS", "1000"), ("扣款", "DEDUCTION", "100")]:
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    url = "/api/payroll/periods/2026-11-16/employees/1/payments"
    data = {"pool_id": 1, "occurred_on": "2026-12-16", "amount": "900"}
    missing = seeded_client.post(url, headers={**headers, "Idempotency-Key": "missing-proof"}, json=data)
    assert missing.status_code == 422 and "发放凭证" in missing.text
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    paid = seeded_client.post(url, headers={**headers, "Idempotency-Key": "deduction-income"},
                              json={**data, "proof_images": [png]})
    assert paid.status_code == 201, paid.text
    monthly = seeded_client.get("/api/reports/monthly-pnl", headers=headers,
                                params={"from": "2026-12-15", "to": "2026-12-15"}).json()["total"]
    assert Decimal(monthly["studio_expense"]) == 0
    assert Decimal(monthly["studio_other_income"]) == 0
    assert Decimal(monthly["operating_profit"]) == 0
    assert Decimal(monthly["recognized_expense"]) == Decimal(monthly["recognized_income"]) == Decimal(monthly["net_profit"]) == 0
    flows = list(seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")))
    for flow in flows:
        files = seeded_client.get("/api/attachments", headers=headers, params={
            "entity_type": "cashflow", "entity_id": flow.flow_no,
        }).json()["items"]
        assert len(files) == (1 if flow.direction == "OUT" else 0)
    with count_selects(seeded_db) as queries:
        ledger = seeded_client.get("/api/cashflows", headers=headers).json()["items"]
    payroll_rows = {row["flow_no"]: row for row in ledger if row["entry_source"] == "PAYROLL"}
    assert set(payroll_rows) == {flow.flow_no for flow in flows}
    assert all(row["payroll_user_id"] == 1 and row["payroll_month"] == "2026-11" for row in payroll_rows.values())
    assert sum(n for (sql, _), n in queries.items() if "FROM payroll_payments" in sql) == 1
    # 和内部划转按同一顺序分配出、入流水号，避免两个事务各持一条编号序列。
    assert [flow.direction for flow in sorted(flows, key=lambda x: x.id)] == ["OUT", "IN"]
    assert sorted((flow.direction, Decimal(flow.amount)) for flow in flows) == [("IN", Decimal("100")), ("OUT", Decimal("1000"))]
    detail = seeded_client.get("/api/payroll/periods/2026-11-16/employees/1", headers=headers).json()
    payment = detail["payments"][0]
    assert payment["deduction_flow_no"] == next(f.flow_no for f in flows if f.direction == "IN")
    assert Decimal(payment["gross_amount"]) == 1000
    assert Decimal(payment["deduction_amount"]) == 100
    from app.domain.foundation import AuditLog
    audit = seeded_db.scalar(select(AuditLog).where(AuditLog.action == "PAYROLL_PAYMENT"))
    assert audit.after_json["deduction_flow_no"] == payment["deduction_flow_no"]
    voided = seeded_client.post(f"/api/payroll/payments/{paid.json()['id']}/void", headers=headers,
                                json={"reversed_on": "2026-12-01", "reason": "误登记"})
    assert voided.status_code == 404
    flows = list(seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")))
    assert len(flows) == 2


def _confirm_salary(db, month, end):
    start = date.fromisoformat(month)
    preview = calculate_batch(db, start, end)
    return calculate_batch(db, start, end, actor="pytest", revision=preview["revision"])


def test_payroll_writes_share_one_calendar_and_keep_employee_revisions(seeded_db):
    """工资登记、结算和首发各读取一次日历，使用全员摘要版本核对指定员工。"""
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.reading import payroll_overview
    from app.finance.payroll.writes import add_item, pay

    month = "2026-12-16"
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    bonus, deduction = [PayrollProject(name=kind, kind=kind, created_by="pytest", updated_by="pytest")
                        for kind in ("BONUS", "DEDUCTION")]
    seeded_db.add_all([bonus, deduction])
    seeded_db.flush()
    counts = []
    for uid, project, amount in [(1, bonus, "25"), (2, deduction, "3"), (1, deduction, "5")]:
        with count_selects(seeded_db) as queries:
            add_item(seeded_db, month=month, user_id=uid, project_id=project.id, amount=Decimal(amount),
                     note=None, actor="pytest")
        counts.append(sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql))
    start, end = date.fromisoformat(month), date(2026, 12, 31)
    preview = calculate_batch(seeded_db, start, end)
    with count_selects(seeded_db) as queries:
        batch = calculate_batch(seeded_db, start, end, actor="pytest", revision=preview["revision"])
    assert next(row for row in batch["items"] if row["user_id"] == 2)["next_carry"] == "3.00"
    counts.append(sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql))
    summary = payroll_overview(seeded_db, month, summary_only=True)
    revisions = {row["user_id"]: row["revision"] for row in summary["items"]}
    with count_selects(seeded_db) as queries:
        payment = pay(seeded_db, month=month, user_id=1, amount=Decimal("20"), pool_id=1,
                      occurred_on=date(2027, 1, 1), actor="pytest", user=user, note=None, expected_revision=revisions[1])
    assert payment["remaining"] == "0.00"
    counts.append(sum(n for (sql, _), n in queries.items() if "payroll_period_policies" in sql))
    assert counts == [1, 1, 1, 1, 1]


def test_locked_salary_payment_batches_deductions_and_reuses_order_snapshot(seeded_db):
    """续发只读已锁快照和实发合计，历史付款增加时不逐笔回查，累计扣款精确到分。"""
    from sqlalchemy import select
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.payroll.writes import add_item, pay

    day = date(2026, 11, 17)
    month = "2026-11-16"
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    project = PayrollProject(name="扣款", kind="DEDUCTION", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("10"), note=None, actor="pytest")
    _confirm_salary(seeded_db, month, date(2026, 12, 15))
    counts = []
    for index in range(5):
        with count_selects(seeded_db) as reads:
            row, = period_commissions(seeded_db, month, employee_id=1, viewer=user)["items"]
        if index:
            assert not any("order_events" in sql or "order_profit_allocations" in sql for sql, _ in reads)
            assert row["orders"][0]["direction"] == "PROFIT"
            assert row["revision"] == period_commissions(seeded_db, month)["items"][0]["revision"]
        seeded_db.expunge_all()
        with count_selects(seeded_db) as queries:
            result = pay(seeded_db, month=month, user_id=1, pool_id=1, occurred_on=date(2026, 12, 16), amount=Decimal("10"),
                         actor="pytest", user=user, note=None, expected_revision=row["revision"])
        if index:
            counts.append(sum(n for (sql, _), n in queries.items() if "FROM payroll_payments" in sql or "FROM cashflow " in sql))
    assert result["remaining"] == "0.00"
    flows = seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")).all()
    assert sum(f.amount for f in flows if f.direction == "IN") == Decimal("10.00")
    assert sum(f.amount for f in flows if f.direction == "OUT") == Decimal("60.00")
    assert counts == [1, 1, 1, 1]
    assert not any("order_events" in sql or "order_profit_allocations" in sql for sql, _ in queries)


def test_locked_payroll_payment_counts_historical_refund_only_voucher(seeded_db):
    """旧工资只有扣款退回凭证时，后续实发按已退净额补足差额。"""
    from sqlalchemy import select
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject, PayrollStatement
    from app.domain.trade_models.cashflow import Cashflow
    from app.finance.payroll.writes import add_item, pay

    month = "2026-10-16"
    user = CurrentUser.build(id=1, username="admin", roles=["ADMIN"])
    project = PayrollProject(name="工资", kind="BONUS", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("100"), note=None, actor="pytest")
    request = dict(month=month, user_id=1, pool_id=1, occurred_on=date(2026, 11, 17), actor="pytest", user=user, note=None)
    import pytest
    from app.core.errors import Validation

    with pytest.raises(Validation, match="先统一核算"):
        pay(seeded_db, **request, amount=Decimal("10"))
    assert not seeded_db.scalar(select(PayrollStatement.locked_at))
    _confirm_salary(seeded_db, month, date(2026, 11, 15))
    first = pay(seeded_db, **request, amount=Decimal("10"))
    statement = seeded_db.scalar(select(PayrollStatement).where(PayrollStatement.user_id == 1))
    statement.snapshot = {**statement.snapshot, "deduction_adjustment": "20.00"}
    seeded_db.get(Cashflow, first["cashflow_id"]).category = "工资扣款退回"
    seeded_db.flush()
    row, = period_commissions(seeded_db, month)["items"]
    assert row["payments"][0]["deduction_amount"] == "-10.00"
    assert pay(seeded_db, **request, amount=Decimal("50"), expected_revision=row["revision"])["remaining"] == "40.00"
    row, = period_commissions(seeded_db, month)["items"]
    second = row["payments"][1]
    assert (second["gross_amount"], second["deduction_amount"]) == ("48.00", "-2.00")


def test_split_salary_prorates_deduction_with_exact_final_total(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    for name, kind, amount in [("工资", "BONUS", "1000"), ("扣款", "DEDUCTION", "100")]:
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                           json={"project_id": project["id"], "amount": amount})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    for index in range(2):
        paid = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": f"deduction-split-{index}"},
                                  json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "450"})
        assert paid.status_code == 201, paid.text
    flows = list(seeded_db.scalars(select(Cashflow).where(Cashflow.entry_source == "PAYROLL")))
    assert sorted((flow.direction, Decimal(flow.amount)) for flow in flows) == [
        ("IN", Decimal("50")), ("IN", Decimal("50")), ("OUT", Decimal("500")), ("OUT", Decimal("500"))]


def test_salary_operating_period_keeps_actual_cashflow_dates(seeded_client, seeded_db, headers):
    from app.domain.trade_models.cashflow import Cashflow
    from app.operations.reports.monthly_details import monthly_details
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    base = "/api/payroll/periods/2026-11-16/employees/1"
    for kind, amount in (("BONUS", "1000"), ("DEDUCTION", "100")):
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": kind, "kind": kind}).json()
        added = seeded_client.post(base + "/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    for paid_on in (date(2026, 12, 17), date(2026, 12, 16)):
        paid = seeded_client.post(base + "/payments", headers={**headers, "Idempotency-Key": str(uuid4())},
                                  json={"pool_id": 1, "occurred_on": paid_on.isoformat(), "amount": "450"})
        assert paid.status_code == 201, paid.text
        assert seeded_db.get(Cashflow, paid.json()["cashflow_id"]).occurred_on == paid_on
        actual = monthly_pnl_report(seeded_db, from_date=paid_on, to_date=paid_on)["total"]
        assert actual["net_profit"] == 0
        assert actual["operating_profit"] == 0
        assert not monthly_details(seeded_db, "studio_expense", paid_on, paid_on, None)
    start, end = date(2026, 11, 16), date(2026, 12, 15)
    period = monthly_pnl_report(seeded_db, from_date=start, to_date=end)
    assert period["total"]["operating_profit"] == -900
    assert period["total"]["net_profit"] == -900
    assert [row["operating_profit"] for row in period["items"]] == [-900]
    for metric, amount in (("studio_expense", 900), ("studio_other_income", 0)):
        rows = monthly_details(seeded_db, metric, start, end, None)
        assert [(row["day"], row["amount"]) for row in rows] == ([(start, amount)] if amount else [])
        assert period["total"][metric] == amount


def test_repay_with_historical_voids_does_not_create_deduction_refund(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.trade_models.cashflow import Cashflow
    from app.domain.payroll import PayrollPayment
    from app.core.time import now_second
    from app.shared.numbering import allocate_flow_no
    for name, kind, amount in [("工资", "BONUS", "0.06"), ("扣款", "DEDUCTION", "0.01")]:
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        added = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/items",
                                   headers={**headers, "Idempotency-Key": f"rounding-{kind}"},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    ids = []
    for index in range(5):
        paid = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": f"rounding-pay-{index}"},
                                  json={"pool_id": 1, "occurred_on": "2026-12-01", "amount": "0.01"})
        assert paid.status_code == 201, paid.text
        ids.append(paid.json()["id"])
    for index in (0, 1, 3, 4):
        payment = seeded_db.get(PayrollPayment, ids[index])
        for flow_id in (payment.cashflow_id, payment.deduction_cashflow_id):
            if flow_id is None:
                continue
            original = seeded_db.get(Cashflow, flow_id)
            direction = "IN" if original.direction == "OUT" else "OUT"
            seeded_db.add(Cashflow(flow_no=allocate_flow_no(seeded_db, direction), pool_id=original.pool_id,
                                   occurred_on=date(2026, 12, 1), ledger_type="STUDIO", accounting_attribute="REVERSAL",
                                   category="REVERSAL", direction=direction, amount=original.amount,
                                   source_type="REVERSAL", source_id=original.flow_no, entry_source="PAYROLL",
                                   created_by="pytest", updated_by="pytest"))
        payment.voided_at = now_second()
    seeded_db.flush()
    paid = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": "rounding-repay"},
                              json={"pool_id": 1, "occurred_on": "2026-12-01", "amount": "0.01"})
    assert paid.status_code == 201, paid.text
    flow = seeded_db.get(Cashflow, paid.json()["cashflow_id"])
    assert flow.direction == "OUT" and flow.category == "工资" and flow.amount == Decimal("0.01")
    assert not seeded_db.scalar(select(Cashflow.id).where(Cashflow.category == "工资扣款退回"))
    for index in range(3):
        result = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                                    headers={**headers, "Idempotency-Key": f"rounding-final-{index}"},
                                    json={"pool_id": 1, "occurred_on": "2026-12-01", "amount": "0.01"})
        assert result.status_code == 201, result.text
    from app.finance.cashflow.reads.studio_reporting import studio_totals_by_date
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.finance.overview.balances import pool_balance
    assert studio_totals_by_date(seeded_db) == {date(2026, 10, 16): (0, Decimal("0.05"))}
    total = monthly_pnl_report(seeded_db, from_date=date(2026, 12, 1), to_date=date(2026, 12, 1))["total"]
    assert total["net_profit"] == 0
    assert total["operating_profit"] == 0
    prior = monthly_pnl_report(seeded_db, from_date=date(2026, 11, 15), to_date=date(2026, 11, 15))["total"]
    assert prior["operating_profit"] == 0
    assert prior["net_profit"] == 0
    original = date(2026, 10, 16)
    assert monthly_pnl_report(seeded_db, from_date=original, to_date=original)["total"]["net_profit"] == Decimal("-0.05")
    assert pool_balance(seeded_db, 1)["available"] == Decimal("-0.05")










def test_finance_viewer_cannot_read_payroll(seeded_client, viewer_headers):
    assert seeded_client.get("/api/payroll/period?include_resources=true", headers=viewer_headers).status_code == 403
    response = seeded_client.get("/api/payroll/periods/2026-11-16", headers=viewer_headers)
    assert response.status_code == 403


def test_payday_configuration_survives_reload(seeded_client, headers):
    result = seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 10})
    assert result.status_code == 200, result.text
    loaded = seeded_client.get("/api/payroll/settings", headers=headers)
    assert loaded.json()["payday"] == 10
    period = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    assert period["summary"] == {
        "payable": "0.00", "paid": "0.00", "remaining": "0.00",
        "payday": 10, "is_historical": True, "payment_due": False,
    }
    invalid = seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 32})
    assert invalid.status_code == 422


def test_project_configuration_and_draft_item_removal(seeded_client, headers):
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "业绩奖金", "kind": "BONUS"}).json()
    added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project["id"], "amount": "120.00", "note": "奖金"})
    assert added.status_code == 201, added.text
    project_edit = seeded_client.patch(f"/api/payroll/projects/{project['id']}", headers={**headers, "Idempotency-Key": str(uuid4())},
                                       json={"name": "业绩奖励", "active": False})
    assert project_edit.status_code == 200, project_edit.text
    month = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    employee = next(row for row in month["items"] if row["user_id"] == 1)
    assert employee["items"][0]["name"] == "业绩奖金"
    assert Decimal(employee["bonus"]) == Decimal("120.00")
    removed = seeded_client.delete(f"/api/payroll/items/{added.json()['id']}", headers=headers)
    assert removed.status_code == 204, removed.text
    month = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert month["items"] == []
    assert month["summary"]["payment_due"] is False
    assert seeded_client.get("/api/payroll/periods/2026-11-16/employees/1", headers=headers).status_code == 404
    entry = seeded_client.get("/api/payroll/period?on=2026-11-20&include_resources=true", headers=headers).json()
    assert entry["salary"]["items"] == []
    assert entry["salary"]["summary"]["payment_due"] is False


def test_payroll_item_retry_does_not_duplicate_bonus(seeded_client, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    url = "/api/payroll/periods/2026-10-16/employees/1/items"
    draft_headers = {**headers, "Idempotency-Key": "payroll-bonus-retry"}
    payload = {"project_id": project["id"], "amount": "120.00"}
    assert seeded_client.post(url, headers=headers, json=payload).status_code == 422
    first = seeded_client.post(url, headers=draft_headers, json=payload)
    retry = seeded_client.post(url, headers=draft_headers, json=payload)
    assert first.status_code == 201 and retry.status_code == 201
    assert retry.json() == first.json()
    conflict = seeded_client.post(url, headers=draft_headers, json={**payload, "amount": "130.00"})
    assert conflict.status_code == 409
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert Decimal(employee["bonus"]) == Decimal("120.00")
    assert seeded_client.delete(f"/api/payroll/items/{first.json()['id']}", headers=headers).status_code == 204
    assert seeded_client.post(url, headers=draft_headers, json=payload).status_code == 409
    fresh = seeded_client.post(url, headers={**headers, "Idempotency-Key": "new-bonus-draft"}, json=payload)
    assert fresh.status_code == 201 and fresh.json()["id"] != first.json()["id"]


def test_first_day_period_draft_item_can_be_removed(seeded_client, seeded_db, headers):
    from app.domain.payroll import PayrollPeriodPolicy
    seeded_db.add(PayrollPeriodPolicy(effective_from=date(1, 1, 1), start_day=1,
                                      created_by="pytest", updated_by="pytest"))
    seeded_db.flush()
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    item = seeded_client.post("/api/payroll/periods/2026-11-01/employees/1/items",
                              headers={**headers, "Idempotency-Key": "first-day-item"},
                              json={"project_id": project["id"], "amount": "120"})
    assert item.status_code == 201, item.text
    result = seeded_client.delete(f"/api/payroll/items/{item.json()['id']}", headers=headers)
    assert result.status_code == 204, result.text


def test_unconfigured_order_blocks_payment(seeded_client, seeded_db, headers):
    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-unconfigured", business_mode="SELF",
                             inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day,
                         actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day,
                   actor="pytest", pool_id=1)
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                       json={"project_id": project["id"], "amount": "100"})
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    issues = view["unidentified_pending_orders"] + [issue for row in view["items"] for issue in row["pending_orders"]]
    assert any(issue["order_id"] == order.id for issue in issues), view
    payment = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                 headers={**headers, "Idempotency-Key": "pending-order"},
                                 json={"pool_id": 1, "occurred_on": "2026-12-01", "amount": "100"})
    assert payment.status_code == 422


def test_profit_start_date_keeps_old_unconfigured_order_from_blocking_payroll(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.options import OptionSet

    day = date(2026, 11, 17)
    account = create_account(seeded_db, game_account="payroll-start-date", business_mode="SELF", inventory_type="RECOVERY", actor="pytest")
    order = create_order(seeded_db, order_type="HS", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest", account_id=account.id)
    for kind, amount in [("BUY", "1000"), ("SELL", "1500")]:
        post_event(seeded_db, order.id, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest", pool_id=1)
    setting = seeded_db.scalar(select(OptionSet).where(OptionSet.code == "BUSINESS_OVERVIEW_REMINDERS"))
    if not setting:
        setting = OptionSet(code="BUSINESS_OVERVIEW_REMINDERS", label="业务提醒", group="SYSTEM", editable=True, options=[], created_by="pytest", updated_by="pytest")
        seeded_db.add(setting)
    setting.options = [*(setting.options or []), {"value": "profit_start_date", "label": "2026-11-18"}]
    seeded_db.flush()
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    issues = view["unidentified_pending_orders"] + [issue for row in view["items"] for issue in row["pending_orders"]]
    assert all(issue["order_id"] != order.id for issue in issues)
    setting.options = [item for item in setting.options if item["value"] != "profit_start_date"]
    seeded_db.flush()
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    issues = view["unidentified_pending_orders"] + [issue for row in view["items"] for issue in row["pending_orders"]]
    assert any(issue["order_id"] == order.id for issue in issues)


def test_salary_can_post_when_account_balance_is_insufficient(seeded_client, headers):
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    added = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    payment = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                 headers={**headers, "Idempotency-Key": "negative-pool"},
                                 json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "100"})
    assert payment.status_code == 201, payment.text


def test_salary_payment_does_not_require_studio_manual_form_fields(seeded_client, seeded_db, headers):
    from app.business.shared.form_config.form_field_admin_ops.writes import create_order_form_field
    create_order_form_field(seeded_db, order_type_code="STUDIOEXP", field_key="receipt",
                            label="支出凭据", required=True, actor="pytest")
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                       json={"project_id": project["id"], "amount": "100"})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    payment = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                 headers={**headers, "Idempotency-Key": "salary-form"},
                                 json={"pool_id": 1, "occurred_on": "2026-12-16", "amount": "100"})
    assert payment.status_code == 201, payment.text
    cancelled = seeded_client.post(f"/api/payroll/payments/{payment.json()['id']}/void", headers=headers,
                                   json={"reason": "误登记", "reversed_on": "2026-12-01"})
    assert cancelled.status_code == 404


def test_salary_may_be_paid_in_parts_from_different_accounts(seeded_client, seeded_db, headers):
    from sqlalchemy import select
    from app.domain.foundation import Pool
    from app.domain.trade_models.cashflow import Cashflow
    pools = list(seeded_db.scalars(select(Pool).where(Pool.status == "ACTIVE").order_by(Pool.id)))[:2]
    assert len(pools) == 2
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items", headers={**headers, "Idempotency-Key": str(uuid4())},
                       json={"project_id": project["id"], "amount": "100"})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    results = []
    for index, (pool, amount) in enumerate(zip(pools, ("70", "30"))):
        response = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/payments",
                                      headers={**headers, "Idempotency-Key": f"split-{index}"},
                                      json={"pool_id": pool.id, "occurred_on": "2026-12-16", "amount": amount})
        assert response.status_code == 201, response.text
        results.append(response.json())
    assert [seeded_db.get(Cashflow, item["cashflow_id"]).pool_id for item in results] == [pool.id for pool in pools]
    assert Decimal(results[-1]["remaining"]) == 0
    from app.finance.overview.balances import pool_balance
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    assert [pool_balance(seeded_db, p.id)["available"] for p in pools] == [Decimal("-70"), Decimal("-30")]
    total = monthly_pnl_report(seeded_db, from_date=date(2026, 12, 15), to_date=date(2026, 12, 15))["total"]
    assert total["net_profit"] == 0
    assert total["operating_profit"] == 0
    for metric in ("recognized_expense", "studio_expense"):
        details = seeded_client.get("/api/reports/monthly-details", headers=headers,
                                    params={"from": "2026-12-15", "to": "2026-12-15", "metric": metric})
        assert details.status_code == 200, details.text
        assert Decimal(details.json()["total"]) == total[metric]
        assert not details.json()["items"]
    view = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    employee = next(row for row in view["items"] if row["user_id"] == 1)
    assert employee["status"] == "PAID" and Decimal(employee["paid"]) == Decimal("100.00")


def test_remaining_locked_salary_can_be_paid_after_next_period_is_settled(seeded_client, headers, monkeypatch):
    from app.finance.payroll import reading

    class December21(date):
        @classmethod
        def today(cls):
            return cls(2026, 12, 21)

    monkeypatch.setattr(reading, "date", December21)
    project = seeded_client.post("/api/payroll/projects", headers=headers,
                                 json={"name": "奖金", "kind": "BONUS"}).json()
    for period, amount in [("2026-11-16", "100"), ("2026-12-16", "50")]:
        added = seeded_client.post(f"/api/payroll/periods/{period}/employees/1/items",
                                   headers={**headers, "Idempotency-Key": f"bonus-{period}"},
                                   json={"project_id": project["id"], "amount": amount})
        assert added.status_code == 201, added.text
    def pay(period, amount, key):
        return seeded_client.post(f"/api/payroll/periods/{period}/employees/1/payments",
                                  headers={**headers, "Idempotency-Key": key},
                                  json={"pool_id": 1, "occurred_on": "2026-12-21", "amount": amount})
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    assert pay("2026-11-16", "40", "old-part").status_code == 201
    partial = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert partial["summary"] == {
        "payable": "100.00", "paid": "40.00", "remaining": "60.00",
        "payday": None, "is_historical": False, "payment_due": False,
    }
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    overdue = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert overdue["summary"]["payment_due"] is True
    assert overdue["summary"]["remaining"] == "60.00"
    _confirm_group(seeded_client, headers, "2026-12-16", "2026-12-20")
    assert pay("2026-12-16", "50", "next-period").status_code == 201
    remaining = pay("2026-11-16", "60", "old-remainder")
    assert remaining.status_code == 201, remaining.text
    assert pay("2026-11-16", "1", "old-excess").status_code == 422
    change = seeded_client.post("/api/payroll/periods/2026-11-16/employees/1/items",
                                headers={**headers, "Idempotency-Key": "old-edit"},
                                json={"project_id": project["id"], "amount": "1"})
    assert change.status_code == 422
    first = seeded_client.get("/api/payroll/periods/2026-11-16", headers=headers).json()
    assert first["summary"]["payment_due"] is False
    employee = next(row for row in first["items"] if row["user_id"] == 1)
    assert employee["status"] == "PAID" and Decimal(employee["paid"]) == 100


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
    from app.finance.payroll.writes import _assert_earlier_statements_settled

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


def test_partial_pay_checks_confirmed_salary_revision(seeded_client, seeded_db, headers):
    employee = "/api/payroll/periods/2026-11-16/employees/1"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "补助", "kind": "BONUS"}).json()
    added = seeded_client.post(employee + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201, added.text
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    before = seeded_client.get(employee, headers=headers).json()
    draft = {"pool_id": 1, "occurred_on": "2026-12-16", "amount": "20", "expected_revision": before["revision"]}
    submit = lambda: seeded_client.post(employee + "/payments", headers={**headers, "Idempotency-Key": uuid4().hex}, json=draft)
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    first = seeded_client.post(employee + "/payments", headers=auth, json=draft)
    assert first.status_code == 201, first.text
    seeded_db.commit()
    receipt = seeded_client.post(employee + "/payments/confirmation", headers=auth, json=draft)
    assert receipt.json() == first.json()
    stale = submit()
    assert stale.status_code == 409, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    current = seeded_client.get(employee, headers=headers).json()
    assert Decimal(current["remaining"]) == 80
    draft["expected_revision"] = current["revision"]
    assert submit().status_code == 201


def _historical_import_file(client, headers, rows):
    from io import BytesIO
    from openpyxl import load_workbook
    project = client.post("/api/payroll/projects", headers=headers, json={"name": "历史工资导入测试", "kind": "BONUS"})
    assert project.status_code == 201, project.text
    response = client.get("/api/payroll-imports/template", headers=headers)
    assert response.status_code == 200, response.text
    workbook = load_workbook(BytesIO(response.content))
    sheet = workbook["历史工资"]
    assert len(sheet.data_validations.dataValidation) == 3
    options = workbook["下拉选项"]
    assert options.sheet_state == "hidden"
    employee = options["B1"].value
    projects = [cell[0].value for cell in options["C1":f"C{options.max_row}"] if cell[0].value]
    chosen = next(value for value in projects if value.startswith(str(project.json()["id"]) + " · "))
    for month, amount in rows:
        sheet.append([month, employee, chosen, amount, "历史工资导入验收"])
    output = BytesIO()
    workbook.save(output)
    return {"file": ("payroll.xlsx", output.getvalue())}


def test_historical_payroll_import_idempotency_and_payment(seeded_client, seeded_db, headers):
    from sqlalchemy import select, func
    from app.domain.payroll import PayrollItem
    from app.domain.trade_models.cashflow import Cashflow
    files = _historical_import_file(seeded_client, headers, [("2026-10", "100.25")])
    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    preview = seeded_client.post("/api/payroll-imports/preview", headers=headers, files=files)
    assert preview.status_code == 200, preview.text
    assert preview.json()["errors"] == []
    assert preview.json()["rows"][0]["kind"] == "BONUS"
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 0
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    for _ in range(2):
        result = seeded_client.post("/api/payroll-imports/execute", headers=auth, files=files)
        assert result.status_code == 200, result.text
        assert result.json() == {"count": 1}
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 1
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers)
    assert view.status_code == 200, view.text
    employee = next(row for row in view.json()["items"] if row["user_id"] == 1)
    assert Decimal(employee["payable"]) == Decimal("100.25")
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    paid = seeded_client.post("/api/payroll/periods/2026-10-16/employees/1/payments",
                              headers={**headers, "Idempotency-Key": uuid4().hex},
                              json={"pool_id": 1, "occurred_on": "2026-11-16", "amount": "100.25"})
    assert paid.status_code == 201, paid.text
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before + 1


def test_historical_payroll_import_invalid_period_blocks_all(seeded_client, seeded_db, headers):
    from sqlalchemy import select, func
    from app.domain.payroll import PayrollItem
    files = _historical_import_file(seeded_client, headers, [("2026-10-16", "10"), ("2026-11-16", "20")])
    result = seeded_client.post("/api/payroll-imports/preview", headers=headers, files=files)
    assert result.status_code == 200, result.text
    assert result.json()["errors"][0]["row"] == 3
    response = seeded_client.post("/api/payroll-imports/execute", headers={**headers, "Idempotency-Key": uuid4().hex}, files=files)
    assert response.status_code == 422, response.text
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 0
    for path in ("template", "preview", "execute"):
        kwargs = {"headers": {"X-Dev-User": "viewer"}}
        denied = seeded_client.get(f"/api/payroll-imports/{path}", **kwargs) if path == "template" else seeded_client.post(f"/api/payroll-imports/{path}", files=files, **kwargs)
        assert denied.status_code == 403, denied.text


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


def test_historical_payroll_import_duplicate_needs_fresh_confirmation(seeded_client, headers):
    """重新导入和另存调序需核对上批，确认只生效一次，网络重试不重复计薪。"""
    from io import BytesIO
    from openpyxl import load_workbook
    files = _historical_import_file(seeded_client, headers, [("2026-10-16", "90"), ("2026-10-16", "10.25")])

    def submit(**options):
        return seeded_client.post("/api/payroll-imports/execute", files=files,
                                  headers={**headers, "Idempotency-Key": uuid4().hex, **options})

    assert submit().status_code == 200
    assert submit().status_code == 409
    book = load_workbook(BytesIO(files["file"][1]))
    sheet = book["历史工资"]
    sheet["D2"].value, sheet["D3"].value = "10.25", "90.00"
    output = BytesIO()
    book.save(output)
    files = {"file": ("resaved.xlsx", output.getvalue())}
    previous = seeded_client.post("/api/payroll-imports/preview", headers=headers, files=files).json()["duplicate"]
    assert (previous["count"], previous["bonus"], previous["deduction"]) == (2, "100.25", "0.00")
    assert submit().status_code == 409
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    assert Decimal(view["summary"]["payable"]) == Decimal("100.25")
    confirmation = {"X-Duplicate-Confirmation": previous["confirmation"]}
    key = uuid4().hex
    for _ in range(2):
        assert submit(**confirmation, **{"Idempotency-Key": key}).status_code == 200
    assert submit(**confirmation).status_code == 409
    view = seeded_client.get("/api/payroll/periods/2026-10-16", headers=headers).json()
    assert Decimal(view["summary"]["payable"]) == Decimal("200.50")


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


def test_payroll_period_alias_retries_use_one_item_and_payment(seeded_client, seeded_db, headers):
    """同一期次不同日期写法重试时，奖金和工资发放只入账一次，确认接口返回同一笔付款。"""
    from app.finance.overview.balances import pool_balance

    root = "/api/payroll/periods/2026-11-16/employees/1"
    compact = root.replace("2026-11-16", "20261116")
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "跨期奖金", "kind": "BONUS"}).json()
    item_headers = {**headers, "Idempotency-Key": uuid4().hex}
    item = {"project_id": project["id"], "amount": "100"}
    first = seeded_client.post(root + "/items", headers=item_headers, json=item)
    assert first.status_code == 201, first.text
    retry = seeded_client.post(compact + "/items", headers=item_headers, json=item)
    assert retry.status_code == 201 and retry.json() == first.json()
    revision = seeded_client.get(root, headers=headers).json()["revision"]
    assert seeded_client.get(compact, headers=headers).json()["revision"] == revision
    week = root.replace("2026-11-16", "2026-W47-1")
    assert seeded_client.post(week + "/items", headers=item_headers, json=item).json() == first.json()

    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    before = pool_balance(seeded_db, 1)["available"]
    pay_headers = {**headers, "Idempotency-Key": uuid4().hex}
    payment = {"pool_id": 1, "amount": "30", "occurred_on": date.today().isoformat()}
    saved = seeded_client.post(compact + "/payments", headers=pay_headers, json=payment)
    assert saved.status_code == 201, saved.text
    seeded_db.commit()
    confirmed = seeded_client.post(root + "/payments/confirmation", headers=pay_headers, json=payment)
    assert confirmed.status_code == 200 and confirmed.json() == saved.json()
    repeated = seeded_client.post(root + "/payments", headers=pay_headers, json=payment)
    assert repeated.status_code == 201 and repeated.json() == saved.json()
    assert pool_balance(seeded_db, 1)["available"] == before - 30
    row = seeded_client.get(root, headers=headers).json()
    assert Decimal(row["remaining"]) == 70 and len(row["payments"]) == 1


def test_payroll_retry_recognizes_existing_compact_period_receipt(seeded_client, seeded_db, headers):
    """旧版紧凑日期付款回执仍可核单，重试不可再次扣减资金余额。"""
    from sqlalchemy import select
    from app.domain.foundation import IdempotencyRecord
    from app.finance.overview.balances import pool_balance

    root = "/api/payroll/periods/2026-11-16/employees/1"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "历史奖金", "kind": "BONUS"}).json()
    added = seeded_client.post(root + "/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                               json={"project_id": project["id"], "amount": "100"})
    assert added.status_code == 201, added.text
    key = uuid4().hex
    auth = {**headers, "Idempotency-Key": key}
    data = {"pool_id": 1, "amount": "20", "occurred_on": date.today().isoformat()}
    _confirm_group(seeded_client, headers, "2026-11-16", "2026-12-15")
    first = seeded_client.post(root + "/payments", headers=auth, json=data)
    assert first.status_code == 201, first.text
    receipt = seeded_db.scalar(select(IdempotencyRecord).where(IdempotencyRecord.key == key))
    receipt.scope = "payroll/20261116/1"
    seeded_db.commit()
    balance = pool_balance(seeded_db, 1)["available"]
    confirmation = seeded_client.post(root + "/payments/confirmation", headers=auth, json=data)
    retry = seeded_client.post(root + "/payments", headers=auth, json=data)
    assert pool_balance(seeded_db, 1)["available"] == balance
    assert confirmation.json() == retry.json() == first.json()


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


def test_workspace_batch_locks_exact_dates_and_all_employees_once(seeded_client, seeded_db, headers):
    """跨月全员核算只取选中日期，阻断重叠和今天，分次发放沿用原核算。"""
    from sqlalchemy import func, select
    from app.domain.trade_models.cashflow import Cashflow

    api = "/api/payroll/batches"
    root = "/api/payroll/periods/2026-11-16/employees"
    project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": "补贴", "kind": "BONUS"}).json()
    for uid, day, amount in [(1, "2026-11-29", "5"), (1, "2026-12-06", "40"), (2, "2026-11-30", "50")]:
        result = seeded_client.post(f"{root}/{uid}/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"project_id": project["id"], "recognized_on": day, "amount": amount})
        assert result.status_code == 201, result.text
    selected = {"start": "2026-11-30", "end": "2026-12-06"}
    def preview(**params):
        return seeded_client.get(api + "/preview", headers=headers, params={**selected, **params})
    assert preview(end=date.today().isoformat()).status_code == 422
    before = seeded_db.scalar(select(func.count(Cashflow.id)))
    result = preview()
    assert result.status_code == 200, result.text
    assert Decimal(result.json()["total"]) == 90
    assert len(result.json()["items"]) == 2
    payload = {**selected, "revision": result.json()["revision"]}
    assert seeded_client.post(api, headers=headers, json={**payload, "revision": "old"}).status_code == 409
    saved = seeded_client.post(api, headers=headers, json=payload)
    assert saved.status_code == 200, saved.text
    assert seeded_db.scalar(select(func.count(Cashflow.id))) == before
    assert seeded_client.post(api, headers=headers, json=payload).status_code == 422
    assert preview(start="2026-12-06", end="2026-12-07").status_code == 422
    assert Decimal(preview(start="2026-11-29", end="2026-11-29").json()["total"]) == 5
    path = "/api/payroll/periods/2026-11-30"
    view = seeded_client.get(path, headers=headers).json()
    assert view["batch_confirmed"] and view["period_end"] == selected["end"]
    assert len(view["items"]) == 2 and all(row["locked_at"] for row in view["items"])
    for amount, remaining in [("15", "25"), ("25", "0")]:
        result = seeded_client.post(path + "/employees/1/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                    json={"pool_id": 1, "amount": amount, "occurred_on": "2026-12-07"})
        assert result.status_code == 201, result.text
        assert Decimal(result.json()["remaining"]) == Decimal(remaining)


def _confirm_group(client, headers, start, end):
    dates = {"start": start, "end": end}
    preview = client.get("/api/payroll/batches/preview", headers=headers, params=dates)
    assert preview.status_code == 200, preview.text
    result = client.post("/api/payroll/batches", headers=headers, json={**dates, "revision": preview.json()["revision"]})
    assert result.status_code == 200, result.text


def test_batch_carry_split_payment_only_changes_cash_balance(seeded_client, seeded_db, headers):
    """负工资只抵下一次应发。跨月分次发放不重复扣分润、奖金和扣款。"""
    from app.finance.overview.balances import pool_balance
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    root = "/api/payroll/periods/"
    for name, kind, amount, start, day in (
        ("上月扣款", "DEDUCTION", "10", "2026-10-16", "2026-11-15"),
        ("当月奖金", "BONUS", "20", "2026-11-16", "2026-11-30"),
        ("当月扣款", "DEDUCTION", "5", "2026-11-16", "2026-12-01"),
    ):
        project = seeded_client.post("/api/payroll/projects", headers=headers, json={"name": name, "kind": kind}).json()
        added = seeded_client.post(root + start + "/employees/1/items", headers={**headers, "Idempotency-Key": uuid4().hex},
                                   json={"project_id": project["id"], "amount": amount, "recognized_on": day})
        assert added.status_code == 201, added.text
    day = date(2026, 11, 30)
    order = create_order(seeded_db, order_type="TH", trade_date=day, actor="pytest",
                         form_extra={"business_responsible_ids": [1]})
    for kind, amount in (("BUY", "100"), ("SELL", "150")):
        post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(seeded_db, order.id, items=[{"user_id": 1, "role": "OWNER", "allocation_rate": "60"}], actor="pytest")
    seeded_db.flush()

    def profits():
        report = monthly_pnl_report(seeded_db, from_date=date(2026, 11, 1), to_date=date(2027, 1, 31))
        return [(row["month"], row["studio_net"], row["operating_profit"], row["net_profit"]) for row in report["items"]]

    expected = [("2026-11", 10, 40, 10), ("2026-12", -5, 5, 5)]
    assert profits() == expected
    balance = pool_balance(seeded_db, 1)["available"]
    _confirm_group(seeded_client, headers, "2026-10-16", "2026-11-15")
    _confirm_group(seeded_client, headers, "2026-11-30", "2026-12-01")
    path = root + "2026-11-30"
    row, = seeded_client.get(path, headers=headers).json()["items"]
    assert [Decimal(row[key]) for key in ("profit", "bonus", "deduction", "carry", "payable")] == [30, 20, 5, 10, 35]
    assert pool_balance(seeded_db, 1)["available"] == balance
    assert profits() == expected
    for paid_on, amount, remaining in (("2026-12-02", 15, 20), ("2027-01-01", 20, 0)):
        paid = seeded_client.post(path + "/employees/1/payments", headers={**headers, "Idempotency-Key": uuid4().hex},
                                  json={"pool_id": 1, "occurred_on": paid_on, "amount": str(amount)})
        assert paid.status_code == 201, paid.text
        assert Decimal(paid.json()["remaining"]) == remaining
        assert pool_balance(seeded_db, 1)["available"] == balance - (35 - remaining)
        assert profits() == expected


def test_confirmed_batch_excludes_late_employee_orders(seeded_db):
    """全员核算后，未入批员工的个人工资与全员列表一致，不将后补订单显示为当期应发。"""
    from app.core.security import CurrentUser
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.writes import add_item

    month = "2026-11-16"
    project = PayrollProject(name="补贴", kind="BONUS", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("30"), note=None, actor="pytest")
    _confirm_salary(seeded_db, month, date(2026, 12, 15))

    day = date(2026, 11, 19)
    order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [2]},
                         trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(seeded_db, order.id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "20"},
        {"user_id": 2, "role": "OWNER", "allocation_rate": "40"},
    ], actor="pytest")
    viewer = CurrentUser(id=2, username="personal", roles=(), permissions=frozenset({"payroll.read"}), owner_scope="ALL")
    assert [row["user_id"] for row in period_commissions(seeded_db, month)["items"]] == [1]
    with count_selects(seeded_db) as queries:
        personal = period_commissions(seeded_db, month, viewer=viewer)
    assert personal["items"] == []
    assert personal["batch_confirmed"]
    assert not any("order_profit_allocations" in sql for sql, _ in queries)
    assert period_commissions(seeded_db, month, employee_id=2)["items"] == []

    # 已结算人员参与的整单按原规则顺延，预览、确认和分润快照必须保留原周期。
    from sqlalchemy import select
    from app.domain.payroll import PayrollOrderLock
    next_month = "2026-12-16"
    draft = period_commissions(seeded_db, next_month)
    expected = {1: Decimal("20"), 2: Decimal("40")}
    assert {row["user_id"]: Decimal(row["profit"]) for row in draft["items"]} == expected
    batch = _confirm_salary(seeded_db, next_month, date(2026, 12, 31))
    assert {row["user_id"]: Decimal(row["profit"]) for row in batch["items"]} == expected
    assert all(row["orders"][0]["deferred_from"] == month for row in batch["items"])
    lock = seeded_db.scalar(select(PayrollOrderLock).where(PayrollOrderLock.order_id == order.id))
    assert lock.snapshot["deferred_from"] == month
    assert not period_commissions(seeded_db, "2027-01-01")["items"]


def test_batch_gap_keeps_unselected_orders_and_defers_only_closed_dates(seeded_db):
    """跳过的订单留待原日期补算，已核算日期后补的分润即使员工未入批也只顺延一次。"""
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.writes import add_item

    month = "2026-11-16"
    project = PayrollProject(name="奖励", kind="BONUS", created_by="pytest", updated_by="pytest")
    seeded_db.add(project)
    seeded_db.flush()
    add_item(seeded_db, month=month, user_id=1, project_id=project.id, amount=Decimal("10"),
             recognized_on=date(2026, 12, 3), note=None, actor="pytest")

    def sale(day, uid):
        order = create_order(seeded_db, order_type="TH", form_extra={"business_responsible_ids": [uid]},
                             trade_date=day, actor="pytest")
        for kind, amount in [("BUY", "100"), ("SELL", "200")]:
            post_event(seeded_db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount),
                       occurred_on=day, actor="pytest")
        set_allocations(seeded_db, order.id, items=[
            {"user_id": uid, "role": "OWNER", "allocation_rate": "60"},
        ], actor="pytest")
        return order.id

    gap = sale(date(2026, 11, 28), 1)
    _confirm_salary(seeded_db, "2026-12-01", date(2026, 12, 5))
    late = sale(date(2026, 12, 3), 2)
    following = period_commissions(seeded_db, "2026-12-06")
    assert {row["user_id"]: row["order_ids"] for row in following["items"]} == {2: [late]}
    row, = _confirm_salary(seeded_db, "2026-12-06", date(2026, 12, 15))["items"]
    assert row["order_ids"] == [late] and row["orders"][0]["deferred_from"] == "2026-12-01"
    row, = period_commissions(seeded_db, month)["items"]
    assert row["order_ids"] == [gap]
    row, = _confirm_salary(seeded_db, month, date(2026, 11, 30))["items"]
    assert row["order_ids"] == [gap] and "deferred_from" not in row["orders"][0]
    assert period_commissions(seeded_db, "2026-12-16")["items"] == []


def _dated_salary_item(db, kind, day, amount, month="2026-11-16"):
    from app.domain.payroll import PayrollProject
    from app.finance.payroll.writes import add_item

    project = PayrollProject(name=kind + day, kind=kind, created_by="pytest", updated_by="pytest")
    db.add(project)
    db.flush()
    return add_item(db, month=month, user_id=1, project_id=project.id, amount=Decimal(amount),
                    recognized_on=date.fromisoformat(day), note=None, actor="pytest")


def test_batch_does_not_skip_earlier_negative_draft(seeded_db):
    """同一草稿跨选区，后期奖金不能掩盖前期未结扣款。"""
    import pytest
    from app.core.errors import Validation

    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    start, end = date(2026, 12, 1), date(2026, 12, 5)
    preview = calculate_batch(db, start, end)
    _dated_salary_item(db, "DEDUCTION", "2026-11-28", 30)
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, start, end)
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, start, end, actor="pytest", revision=preview["revision"])
    _confirm_salary(db, "2026-11-16", date(2026, 11, 30))
    assert Decimal(_confirm_salary(db, "2026-12-01", end)["total"]) == 70


def test_backfill_open_dates_after_batch(seeded_db):
    """补登未核算日期的奖金和扣款，正工资不修改后期已锁快照。"""
    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    _confirm_salary(db, "2026-12-01", date(2026, 12, 5))
    _dated_salary_item(db, "BONUS", "2026-11-28", 20)
    _dated_salary_item(db, "DEDUCTION", "2026-11-29", 50)
    _dated_salary_item(db, "BONUS", "2026-11-30", 60)
    assert Decimal(_confirm_salary(db, "2026-11-16", date(2026, 11, 30))["total"]) == 30
    assert Decimal(period_commissions(db, "2026-12-01")["items"][0]["payable"]) == 100
    assert period_commissions(db, "2026-12-06")["items"] == []


def test_first_salary_report_uses_earliest_order(seeded_db):
    """手选完整首期后，按实际起点发放并在报表展示完整范围。"""
    from app.core.security import CurrentUser
    from app.finance.cashflow.reads.studio_reporting import studio_payroll_payments
    from app.finance.payroll.writes import pay

    db = seeded_db
    day = date(2026, 6, 10)
    create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]}, trade_date=day, actor="pytest")
    month = "2026-07-16"
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, month)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, month)
    row, = _confirm_salary(db, day.isoformat(), date(2026, 8, 15))["items"]
    assert Decimal(row["payable"]) == 150
    assert row["period_start"] == day.isoformat()
    assert {item["recognized_on"] for item in row["items"]} == {"2026-06-18", "2026-08-01"}
    pay(db, month=day.isoformat(), user_id=1, pool_id=1, occurred_on=date(2026, 8, 22), amount=Decimal(150),
        actor="pytest", user=CurrentUser.build(id=1, username="admin", roles=["ADMIN"]), note=None)
    payment, = studio_payroll_payments(db, occurred_from=None, occurred_to=None, user=None)
    assert (payment["period_start"], payment["period_end"]) == (day, date(2026, 8, 15))


def test_batch_checks_negative_order_share_before_later_bonus(seeded_db):
    """前期亏损分润须与同区间奖金合并判断，净额转正后允许先算后期。"""
    import pytest
    from app.core.errors import Validation

    db = seeded_db
    day = date(2026, 11, 28)
    order = create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                         trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "200"), ("SELL", "100")]:
        post_event(db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount),
                   occurred_on=day, actor="pytest")
    set_allocations(db, order.id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "50"},
    ], actor="pytest")
    _dated_salary_item(db, "BONUS", "2026-12-22", 80, "2026-12-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 12, 21), date(2026, 12, 25))
    _dated_salary_item(db, "BONUS", "2026-12-17", 120, "2026-12-16")
    assert Decimal(_confirm_salary(db, "2026-12-21", date(2026, 12, 25))["total"]) == 80
    _dated_salary_item(db, "BONUS", "2026-12-03", 100)
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 12, 1), date(2026, 12, 5))
    _dated_salary_item(db, "BONUS", "2026-11-29", 120)
    assert Decimal(_confirm_salary(db, "2026-12-01", date(2026, 12, 5))["total"]) == 100


def test_backfilled_negative_salary_is_consumed_once(seeded_db):
    """补算负工资只抵下一次应发，历史快照、实际流水和原日净利润分别核对。"""
    from app.core.security import CurrentUser
    from app.finance.overview.balances import pool_balance
    from app.finance.payroll.writes import pay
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


def _first_salary_studio(db):
    create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                 trade_date=date(2026, 6, 10), actor="pytest")
    return "2026-07-16"


def test_first_salary_accepts_early_item_before_any_statement(seeded_db):
    """首笔项目可以直接登记开业日奖金，不依赖七月工资草稿。"""
    db = seeded_db
    key = _first_salary_studio(db)
    assert period_commissions(db, key)["accounting_start"] == "2026-06-10"
    _dated_salary_item(db, "BONUS", "2026-06-10", 50, key)
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 8, 15))["total"]) == 50


def test_first_salary_split_keeps_unselected_items(seeded_db):
    """按核算日拆分首期，早段和尾段项目可分别核算一次。"""
    from app.finance.payroll.periods import occupied_dates

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    _dated_salary_item(db, "BONUS", "2026-07-03", 10, key)
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 6, 30))["total"]) == 50
    assert Decimal(_confirm_salary(db, "2026-07-01", date(2026, 8, 15))["total"]) == 110
    assert [row["start"] for row in occupied_dates(db)] == [date(2026, 6, 10), date(2026, 7, 1)]


def test_first_salary_lock_cannot_shrink_or_expand(seeded_db):
    """锁定首期后，其他月份入口不能重复登记，新增更早订单不改变已核算范围。"""
    import pytest
    from app.core.errors import Validation
    from app.finance.payroll.periods import occupied_dates

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    _confirm_salary(db, "2026-06-10", date(2026, 8, 15))
    original = occupied_dates(db)
    with pytest.raises(Validation, match="已统一核算"):
        _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-10")
    with pytest.raises(Validation, match="有效的工资月份起始日期"):
        _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-16")
    create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                 trade_date=date(2026, 5, 10), actor="pytest")
    _dated_salary_item(db, "BONUS", "2026-05-20", 10, "2026-05-16")
    assert occupied_dates(db) == original
    with pytest.raises(Validation, match="已核算"):
        calculate_batch(db, date(2026, 6, 16), date(2026, 7, 15))
    assert Decimal(_confirm_salary(db, "2026-05-16", date(2026, 6, 9))["total"]) == 10
    assert occupied_dates(db)[-1] == original[0]


def test_first_salary_middle_then_tail_keeps_early_gap(seeded_db):
    """先算首期中段再算尾段，开业日到中段之前的奖金仍能独立补算。"""
    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-12", 30, key)
    _dated_salary_item(db, "BONUS", "2026-06-25", 40, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 50, key)
    for start, end, amount in [("2026-06-20", date(2026, 6, 30), 40),
                               (key, date(2026, 8, 15), 50),
                               ("2026-06-10", date(2026, 6, 19), 30)]:
        assert Decimal(_confirm_salary(db, start, end)["total"]) == amount


def test_first_salary_split_details_match_batch_across_drafts(seeded_db):
    """首期拆段后，按核算日跨草稿汇总，全员摘要、个人明细和统一核算一致。"""
    from app.finance.payroll.reading import payroll_overview

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _confirm_salary(db, "2026-06-10", date(2026, 6, 30))
    _dated_salary_item(db, "BONUS", "2026-07-03", 10, "2026-07-01")
    summary = payroll_overview(db, key, summary_only=True)
    assert Decimal(summary["summary"]["payable"]) == 110
    for employee in (None, 1):
        row, = period_commissions(db, key, employee_id=employee)["items"]
        assert Decimal(row["payable"]) == 110
        assert row["period_start"] == "2026-07-01"
        assert {entry["recognized_on"] for entry in row["items"]} == {"2026-07-03", "2026-08-01"}
    assert Decimal(_confirm_salary(db, "2026-07-01", date(2026, 8, 15))["total"]) == 110
    assert Decimal(period_commissions(db, "2026-07-01")["items"][0]["payable"]) == 110


def test_positive_first_salary_does_not_block_later_batch(seeded_db):
    """首期跨月扣款和奖金合计为正时，允许先核算后期，不重复扣款。"""
    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "DEDUCTION", "2026-06-18", 30, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _dated_salary_item(db, "BONUS", "2026-08-20", 80, "2026-08-16")
    assert Decimal(calculate_batch(db, date(2026, 6, 10), date(2026, 8, 15))["total"]) == 70
    assert Decimal(_confirm_salary(db, "2026-08-16", date(2026, 9, 15))["total"]) == 80
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 8, 15))["total"]) == 70


def test_first_salary_debt_does_not_cross_closed_gap(seeded_db):
    """已锁中段隔开的早段负工资不能用尾段奖金抵消。"""
    import pytest
    from app.core.errors import Validation

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-25", 40, key)
    _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _confirm_salary(db, "2026-06-20", date(2026, 6, 30))
    _dated_salary_item(db, "DEDUCTION", "2026-06-18", 30, "2026-06-16")
    _dated_salary_item(db, "BONUS", "2026-08-20", 80, "2026-08-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 8, 16), date(2026, 9, 15))


def test_first_salary_debt_stays_with_employee_across_drafts(seeded_db):
    """分段草稿员工可独立查看，其他员工的奖金不能掩盖首期欠款。"""
    import pytest
    from app.core.errors import Validation
    from app.finance.payroll.writes import add_item

    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    bonus = _dated_salary_item(db, "BONUS", "2026-08-01", 100, key)
    _confirm_salary(db, "2026-06-10", date(2026, 6, 30))
    _dated_salary_item(db, "DEDUCTION", "2026-07-03", 130, "2026-07-01")
    add_item(db, month="2026-07-01", user_id=2, project_id=bonus.project_id, amount=Decimal(80),
             recognized_on=date(2026, 7, 4), note=None, actor="pytest")
    row, = period_commissions(db, key, employee_id=2)["items"]
    assert (row["user_id"], Decimal(row["payable"])) == (2, 80)
    _dated_salary_item(db, "BONUS", "2026-08-20", 80, "2026-08-16")
    with pytest.raises(Validation, match="负工资"):
        calculate_batch(db, date(2026, 8, 16), date(2026, 9, 15))
    rows = _confirm_salary(db, "2026-07-01", date(2026, 8, 15))["items"]
    assert {r["user_id"]: Decimal(r["result"]) for r in rows} == {1: -30, 2: 80}
    assert Decimal(_confirm_salary(db, "2026-08-16", date(2026, 9, 15))["total"]) == 50


def test_first_salary_tail_keeps_existing_early_drafts(seeded_db):
    """先算八月尾段不重建六月已有草稿，再补算早段时两张草稿各计一次。"""
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    db = seeded_db
    key = _first_salary_studio(db)
    early = _dated_salary_item(db, "BONUS", "2026-06-18", 50, key)
    extra = _dated_salary_item(db, "BONUS", "2026-06-19", 10, "2026-06-16")
    _dated_salary_item(db, "BONUS", "2026-08-03", 100, key)
    original = early.statement_id, extra.statement_id

    def profits():
        return [(r["month"], r["net_profit"]) for r in monthly_pnl_report(db, group_by_day=True)["items"]]

    before = profits()
    assert Decimal(_confirm_salary(db, "2026-08-01", date(2026, 8, 15))["total"]) == 100
    assert (early.statement_id, extra.statement_id) == original
    row, = _confirm_salary(db, "2026-06-10", date(2026, 7, 31))["items"]
    assert Decimal(row["payable"]) == 60
    assert {entry["id"] for entry in row["items"]} == {early.id, extra.id}
    assert profits() == before


def test_first_salary_early_gap_nets_across_legacy_months(seeded_db):
    """中段锁定前的连续空档跨过旧月份边界，正余额允许先核算尾段。"""
    db = seeded_db
    key = _first_salary_studio(db)
    _dated_salary_item(db, "BONUS", "2026-06-26", 40, key)
    _confirm_salary(db, "2026-06-25", date(2026, 6, 30))
    _dated_salary_item(db, "DEDUCTION", "2026-06-12", 30, "2026-05-16")
    _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-16")
    _dated_salary_item(db, "BONUS", "2026-08-03", 100, key)
    assert Decimal(calculate_batch(db, date(2026, 6, 10), date(2026, 6, 24))["total"]) == 20
    assert Decimal(_confirm_salary(db, "2026-07-01", date(2026, 8, 15))["total"]) == 100
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 6, 24))["total"]) == 20


def test_manual_batch_on_first_legacy_key_uses_only_selected_dates(seeded_db, seeded_client, headers):
    """手选七月十六日不扩展到开业日，前后项目可各自补算，不重复占用日期。"""
    db = seeded_db
    key = _first_salary_studio(db)
    for day, amount in [("2026-06-18", 50), ("2026-07-16", 60), ("2026-07-31", 40), ("2026-08-01", 20)]:
        _dated_salary_item(db, "BONUS", day, amount, key)
    path = "/api/payroll/batches"
    dates = {"start": key, "end": "2026-07-31"}
    preview = seeded_client.get(path + "/preview", headers=headers, params=dates)
    assert preview.status_code == 200, preview.text
    data = preview.json()
    assert Decimal(data["total"]) == 100
    row, = data["items"]
    assert (row["period_start"], row["period_end"]) == (key, dates["end"])
    assert {i["recognized_on"] for i in row["items"]} == {key, dates["end"]}
    payload = {**dates, "revision": data["revision"]}
    result = seeded_client.post(path, headers=headers, json=payload)
    assert result.status_code == 200 and result.json() == dates
    assert seeded_client.get(path, headers=headers).json() == [{**dates, "key": key}]
    assert seeded_client.post(path, headers=headers, json=payload).status_code == 422
    assert Decimal(_confirm_salary(db, "2026-06-10", date(2026, 7, 15))["total"]) == 50
    assert Decimal(_confirm_salary(db, "2026-08-01", date(2026, 8, 15))["total"]) == 20
    locked = period_commissions(db, key)
    assert locked["accounting_start"] == key
    assert Decimal(locked["items"][0]["payable"]) == 100


def test_legacy_first_batch_preserves_frozen_opening_date(seeded_db):
    """历史批次保留旧键和已冻结的开业日起点，不按新手选规则重算。"""
    import pytest
    from app.core.errors import Validation
    from app.core.time import now_second
    from app.domain.payroll import PayrollStatement
    from app.finance.payroll.periods import occupied_dates

    db = seeded_db
    key = date.fromisoformat(_first_salary_studio(db))
    db.add(PayrollStatement(month=key, user_id=1, locked_at=now_second(), created_by="pytest", updated_by="pytest",
                            snapshot={"batch_start": "2026-06-10", "batch_end": "2026-08-15"}))
    db.flush()
    assert occupied_dates(db) == [{"key": key, "start": date(2026, 6, 10), "end": date(2026, 8, 15)}]
    with pytest.raises(Validation, match="已核算"):
        _dated_salary_item(db, "BONUS", "2026-06-18", 50, "2026-06-16")


def test_legacy_settlement_followed_by_batch_defers_late_share_once(seeded_db):
    """后续全员核算不能遮住旧版单人结算，补录分润顺延一次，已抵扣欠款不再结转。"""
    from app.finance.payroll.writes import settle_nonpositive

    db = seeded_db
    month = "2026-11-16"
    _dated_salary_item(db, "DEDUCTION", "2026-11-23", 10)
    row, = period_commissions(db, month)["items"]
    settle_nonpositive(db, month=month, user_id=1, actor="pytest", expected_revision=row["revision"])
    _dated_salary_item(db, "BONUS", "2026-12-20", 20, month="2026-12-16")
    locked = _confirm_salary(db, "2026-12-16", date(2026, 12, 31))
    assert Decimal(locked["total"]) == 10

    day = date(2026, 11, 28)
    order = create_order(db, order_type="TH", form_extra={"business_responsible_ids": [1]},
                         trade_date=day, actor="pytest")
    for kind, amount in [("BUY", "100"), ("SELL", "200")]:
        post_event(db, order.id, pool_id=1, event_type=kind, amount=Decimal(amount), occurred_on=day, actor="pytest")
    set_allocations(db, order.id, items=[
        {"user_id": 1, "role": "OWNER", "allocation_rate": "60"},
    ], actor="pytest")

    for uid in (None, 1):
        draft, = period_commissions(db, "2027-01-01", employee_id=uid)["items"]
        assert draft["order_ids"] == [order.id]
        assert draft["orders"][0]["deferred_from"] == month
        assert Decimal(draft["payable"]) == 60
    batch = _confirm_salary(db, "2027-01-01", date(2027, 1, 1))
    assert Decimal(batch["total"]) == 60
    assert batch["items"][0]["order_ids"] == [order.id]
    assert not period_commissions(db, "2027-01-02")["items"]
    for key in (month, "2026-12-16"):
        old, = period_commissions(db, key)["items"]
        assert old["order_ids"] == []


def test_delete_item_rechecks_owner_after_batch_moves_items(v1_engine, monkeypatch):
    """删除读完旧草稿后，另一连接统一核算，奖金和扣款都不能从已锁工资和利润中消失。"""
    import pytest
    from sqlalchemy import text
    from sqlalchemy.orm import sessionmaker
    from app.core.errors import Validation
    from app.domain.base import Base
    from app.domain.users import User
    from app.finance.cashflow.reads.studio_reporting import _manual_costs
    from app.finance.payroll import writes

    schema = "payroll_delete_" + uuid4().hex
    with v1_engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    isolated = v1_engine.execution_options(schema_translate_map={None: schema})
    factory = sessionmaker(bind=isolated, autoflush=False)
    try:
        Base.metadata.create_all(isolated)
        with factory.begin() as db:
            db.add(User(id=1, username="employee", display_name="员工", password_hash="unused"))
            db.flush()
            bonus = _dated_salary_item(db, "BONUS", "2026-12-03", 100)
            deduction = _dated_salary_item(db, "DEDUCTION", "2026-12-04", 20)
            db.flush()
            ids = [bonus.id, deduction.id]

        original = writes._lock_employee_period

        def confirm_before_lock(*args, **kwargs):
            monkeypatch.setattr(writes, "_lock_employee_period", original)
            with factory.begin() as other:
                _confirm_salary(other, "2026-12-01", date(2026, 12, 5))
            return original(*args, **kwargs)

        monkeypatch.setattr(writes, "_lock_employee_period", confirm_before_lock)
        for item_id, reason in zip(ids, ("归属已变更", "已统一核算"), strict=True):
            with pytest.raises(Validation, match=reason), factory.begin() as db:
                writes.delete_item(db, item_id=item_id, actor="pytest")
        with factory() as db:
            row, = period_commissions(db, "2026-12-01")["items"]
            assert Decimal(row["payable"]) == 80
            assert _manual_costs(db, None, None) == {date(2026, 12, 3): 100, date(2026, 12, 4): -20}
    finally:
        with v1_engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))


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
    from app.finance.payroll.writes import add_item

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


def test_split_salary_reminds_only_for_actual_unpaid_batch(seeded_client, seeded_db, headers):
    """奖金迁入分段工资后，原空草稿不显示待结算，实际待发批次仍提醒。"""
    assert seeded_client.put("/api/payroll/settings", headers=headers, json={"payday": 20}).status_code == 200
    _dated_salary_item(seeded_db, "BONUS", "2026-12-03", 100)
    _confirm_salary(seeded_db, "2026-12-01", date(2026, 12, 5))
    seeded_db.flush()

    def summary(key):
        response = seeded_client.get(f"/api/payroll/periods/{key}?summary_only=true", headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    original = summary("2026-11-16")
    assert original["items"] == []
    assert original["summary"]["payment_due"] is False
    actual = summary("2026-12-01")
    row, = actual["items"]
    assert row["status"] == "UNPAID" and Decimal(row["remaining"]) == 100
    assert actual["summary"]["payment_due"] is True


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
    from app.finance.payroll.writes import add_item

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


def test_historical_salary_month_stays_stable_after_split_and_resave(seeded_client, seeded_db, headers):
    """历史工资跨段后另存原表仍识别重复，奖金不移日、不重复扣减每日净利润。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    files = _historical_import_file(seeded_client, headers, [("2026-10", "100")])

    def execute():
        return seeded_client.post("/api/payroll-imports/execute", files=files,
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    assert execute().status_code == 200
    _dated_salary_item(seeded_db, "BONUS", "2026-10-03", 10, "2026-09-16")
    _confirm_salary(seeded_db, "2026-09-25", date(2026, 10, 5))
    seeded_db.flush()
    book = load_workbook(BytesIO(files["file"][1]))
    book.properties.title = "历史工资另存"
    output = BytesIO()
    book.save(output)
    files = {"file": ("另存.xlsx", output.getvalue())}
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    assert not preview["errors"] and preview["duplicate"]
    assert execute().status_code == 409

    book["历史工资"]["D2"] = 80
    output = BytesIO()
    book.save(output)
    files = {"file": ("补登.xlsx", output.getvalue())}
    assert execute().status_code == 200
    daily = {row["month"]: row["net_profit"] for row in monthly_pnl_report(seeded_db, group_by_day=True)["items"]}
    assert daily["2026-10-16"] == -180
    assert daily.get("2026-10-06", 0) == 0


def test_historical_import_checks_closed_dates_for_employee_outside_batch(seeded_client, seeded_db, headers):
    """历史工资预检和写入按工作室锁定范围拦截未参批员工，整批拒绝不落账。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from sqlalchemy import func, select
    from app.domain.payroll import PayrollItem

    files = _historical_import_file(seeded_client, headers, [("2026-09", 10), ("2026-10", 100)])
    book = load_workbook(BytesIO(files["file"][1]))
    book["历史工资"]["B3"] = book["下拉选项"]["B2"].value
    output = BytesIO()
    book.save(output)
    files = {"file": ("历史.xlsx", output.getvalue())}
    _dated_salary_item(seeded_db, "BONUS", "2026-10-17", 50, "2026-10-16")
    _confirm_salary(seeded_db, "2026-10-16", date(2026, 10, 20))
    seeded_db.flush()
    template = seeded_client.get("/api/payroll-imports/template", headers=headers)
    options = load_workbook(BytesIO(template.content))["下拉选项"]
    months = {cell.value for cell in options["A"]}
    assert "2026-09" in months and "2026-10" not in months
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    issue, = preview["errors"]
    assert issue["row"] == 3 and "已核算" in issue["message"]
    result = seeded_client.post("/api/payroll-imports/execute", files=files,
                                headers={**headers, "Idempotency-Key": uuid4().hex})
    assert result.status_code == 422 and issue["message"] in result.json()["message"]
    assert seeded_db.scalar(select(func.count(PayrollItem.id))) == 1


@pytest.mark.parametrize("mixed_blanks", [False, True])
def test_legacy_payroll_import_resave_checks_previous_split_date(seeded_client, seeded_db, headers, mixed_blanks):
    """旧版按拆段起日登记的整批工资，另存重排后仍需确认，防止重复扣减净利润。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from app.finance.payroll.importing.service import SCOPE
    from app.core.write_revision import write_revision
    from app.shared.audit import record_audit
    from app.operations.reports.monthly_pnl import monthly_pnl_report
    from app.finance.payroll.writes import add_item

    db = seeded_db
    _dated_salary_item(db, "BONUS", "2026-10-03", 10, "2026-09-16")
    _confirm_salary(db, "2026-09-25", date(2026, 10, 5))
    db.flush()
    files = _historical_import_file(seeded_client, headers, [("2026-10", 60), ("2026-10", 40)])
    book = load_workbook(BytesIO(files["file"][1]))
    sheet = book["历史工资"]
    project_id = int(sheet["C2"].value.split(" · ")[0])
    notes = ["", None] if mixed_blanks else [sheet["E2"].value] * 2
    items = [add_item(db, month="2026-10-06", user_id=1, project_id=project_id, amount=Decimal(amount),
                      actor="pytest", note=note) for amount, note in zip((40, 60), notes)]
    if mixed_blanks:
        sheet["E2"] = sheet["E3"] = None
        buffer = BytesIO()
        book.save(buffer)
        files = {"file": ("resaved.xlsx", buffer.getvalue())}
    # 旧审计只记录解析后的起日、项目明细编号和整批签名。
    signature = write_revision(SCOPE, sorted(
        write_revision("2026-10-06", 1, project_id, item.amount, item.note) for item in items
    ))
    record_audit(db, action="PAYROLL_IMPORT", entity_type="payroll_import", entity_id=signature,
                 actor="pytest", after={"count": 2, "item_ids": [item.id for item in items]})
    db.flush()
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    assert preview["duplicate"]["actor"] == "pytest"
    assert {row["recognized_on"] for row in preview["rows"]} == {"2026-10-16"}
    auth = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post("/api/payroll-imports/execute", files=files, headers=auth).status_code == 409
    daily = {r["month"]: r["net_profit"] for r in monthly_pnl_report(db, group_by_day=True)["items"]}
    assert daily["2026-10-06"] == -100 and daily.get("2026-10-16", 0) == 0
    auth.update({"Idempotency-Key": uuid4().hex, "X-Duplicate-Confirmation": preview["duplicate"]["confirmation"]})
    assert seeded_client.post("/api/payroll-imports/execute", files=files, headers=auth).status_code == 200
    assert Decimal(period_commissions(db, "2026-10-16")["items"][0]["bonus"]) == 100


def test_payroll_import_preview_distinguishes_same_month_dates(seeded_client, seeded_db, headers):
    """同月两段显示各自核算日期，明确指定的起日不按月份合并。"""
    _dated_salary_item(seeded_db, "BONUS", "2026-10-03", 10, "2026-09-16")
    _confirm_salary(seeded_db, "2026-09-25", date(2026, 10, 5))
    seeded_db.flush()
    files = _historical_import_file(seeded_client, headers, [("2026-10-06", 37), ("2026-10-16", 37)])
    preview = seeded_client.post("/api/payroll-imports/preview", files=files, headers=headers).json()
    assert [(r["month"], r["recognized_on"]) for r in preview["rows"]] == [
        ("2026-10", "2026-10-06"), ("2026-10", "2026-10-16"),
    ]

    # 新版显式登记 6 日以后，同金额的月份输入按 16 日识别，不误用旧版规则。
    from io import BytesIO
    from openpyxl import load_workbook
    book = load_workbook(BytesIO(files["file"][1]))
    sheet = book["历史工资"]
    sheet.delete_rows(3)

    def upload():
        output = BytesIO()
        book.save(output)
        return {"file": ("核算日期.xlsx", output.getvalue())}

    auth = {**headers, "Idempotency-Key": uuid4().hex}
    assert seeded_client.post("/api/payroll-imports/execute", files=upload(), headers=auth).status_code == 200
    sheet["A2"] = "2026-10"
    monthly = seeded_client.post("/api/payroll-imports/preview", files=upload(), headers=headers).json()
    assert monthly["rows"][0]["recognized_on"] == "2026-10-16"
    assert monthly["duplicate"] is None


def test_payroll_import_blank_notes_match_empty_cells(seeded_client, seeded_db, headers):
    """历史工资空单元格与纯空白备注视为同批，不能重复扣减每日净利润。"""
    from io import BytesIO
    from openpyxl import load_workbook
    from app.operations.reports.monthly_pnl import monthly_pnl_report

    files = _historical_import_file(seeded_client, headers, [("2026-08", 100)])
    book = load_workbook(BytesIO(files["file"][1]))

    def post(action, note):
        book["历史工资"]["E2"] = note
        buffer = BytesIO()
        book.save(buffer)
        return seeded_client.post(f"/api/payroll-imports/{action}", files={"file": ("salary.xlsx", buffer.getvalue())},
                                  headers={**headers, "Idempotency-Key": uuid4().hex})

    assert post("execute", None).status_code == 200
    preview = post("preview", " 　\t").json()
    assert preview["duplicate"] and preview["rows"][0]["note"] is None
    assert post("execute", "   ").status_code == 409
    assert post("preview", "另一批").json()["duplicate"] is None
    daily = monthly_pnl_report(seeded_db, group_by_day=True)["items"]
    assert sum(row["net_profit"] for row in daily) == -100
